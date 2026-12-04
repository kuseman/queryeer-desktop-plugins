package com.queryeer.plugin.mongodb;

import java.util.ArrayList;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.TimeUnit;

import org.bson.BsonArray;
import org.bson.BsonBoolean;
import org.bson.BsonDocument;
import org.bson.BsonInt32;
import org.bson.BsonString;
import org.bson.BsonValue;
import org.bson.json.JsonMode;
import org.bson.json.JsonWriterSettings;

import com.mongodb.MongoCommandException;
import com.mongodb.MongoException;
import com.mongodb.MongoExecutionTimeoutException;
import com.mongodb.MongoOperationTimeoutException;
import com.mongodb.MongoSecurityException;
import com.mongodb.MongoTimeoutException;
import com.mongodb.client.MongoClient;
import com.mongodb.client.MongoDatabase;
import com.queryeer.backend.api.ErrorMessages;
import com.queryeer.backend.api.LargeValueStore;
import com.queryeer.backend.api.LoggerService;
import com.queryeer.backend.api.OutputEvent;
import com.queryeer.backend.api.OutputSeverity;
import com.queryeer.backend.api.QueryEngineProvider;
import com.queryeer.backend.api.QueryPublisher;
import com.queryeer.backend.api.SecuritySessionClosedException;
import com.queryeer.backend.api.metadata.MetadataCache;
import com.queryeer.backend.contract.query.QueryExecuteOptions;
import com.queryeer.backend.contract.query.QueryOutputArtifact;

/** The {@code mongodb} query engine. Thread-safe: executions run on host threads, and {@code invoke}/{@code cancel} may arrive concurrently. */
final class MongoQueryEngineProvider implements QueryEngineProvider
{
    /** Execution intents the host's plan support uses (QueryExecuteOptions.intent). */
    static final String INTENT_ESTIMATED_PLAN = "plan.estimated";
    static final String INTENT_ACTUAL_PLAN = "plan.actual";
    static final String ACTION_PING = "mongodb.ping";
    static final String ACTION_TEST_CONNECTION = "mongodb.testConnection";
    /**
     * A database's estimated document counts, read live: they change all the time, so the metadata cache, which holds the databases, collections, fields and indexes, leaves them out.
     */
    static final String ACTION_COLLECTION_COUNTS = "mongodb.collectionCounts";
    static final String ACTION_VALUES = "mongodb.values";
    static final String ACTION_DOCUMENTS = "mongodb.documents";
    /** Parses and checks a file's text as a run would, without a connection: the editor's diagnostics. */
    static final String ACTION_VALIDATE = "mongodb.validate";
    /** At most this many documents per "Copy document". */
    static final int DOCUMENTS_LIMIT = 1_000;
    static final long DOCUMENTS_MAX_TIME_MS = 10_000;
    /** A field with more distinct values than this gets no suggestions. */
    static final int VALUE_SUGGESTION_LIMIT = 50;
    static final long VALUE_SUGGESTION_MAX_TIME_MS = 2_000;
    /** Collections larger than this get suggestions from a random sample: a full scan rarely finishes within the time limit. */
    static final long VALUE_SUGGESTION_EXACT_MAX_DOCUMENTS = 100_000;
    static final int VALUE_SUGGESTION_SAMPLE_SIZE = 1_000;
    static final String STATE_CONNECTION_ID = "connectionId";
    static final String STATE_DATABASE = "database";

    private final MongoClientCache clients;
    private final FileConnections fileConnections;
    private final LargeValueStore largeValues;
    private final LoggerService logger;
    /** Told which collections queries use, so it keeps their fields fresh; null in tests without one. */
    private final MetadataCache metadata;
    private final CommandPolicy policy = new CommandPolicy();
    private final CommandRunner runner;
    private final Map<String, Execution> executions = new ConcurrentHashMap<>();
    /** Fires {@code TIMEOUT} at the host's deadline, including while a getMore is running (which cannot carry maxTimeMS). */
    private final ScheduledExecutorService watchdogs = Executors.newSingleThreadScheduledExecutor(Thread.ofPlatform()
            .daemon()
            .name("mongodb-timeout-watchdog")
            .factory());

    MongoQueryEngineProvider(MongoClientCache clients, FileConnections fileConnections, LargeValueStore largeValues, MetadataCache metadata, LoggerService logger)
    {
        this.clients = clients;
        this.fileConnections = fileConnections;
        this.largeValues = largeValues;
        this.metadata = metadata;
        this.logger = logger;
        this.runner = new CommandRunner(logger);
    }

    @Override
    public String engineId()
    {
        return MongoBackendPlugin.ENGINE_ID;
    }

    @Override
    public void execute(String queryExecutionId, String fileId, String text, Object engineState, QueryPublisher publisher)
    {
        execute(queryExecutionId, fileId, text, engineState, null, publisher);
    }

    @Override
    public void execute(String queryExecutionId, String fileId, String text, Object engineState, QueryExecuteOptions options, QueryPublisher hostPublisher)
    {
        long start = System.currentTimeMillis();
        Execution execution = new Execution(queryExecutionId, new GuardedPublisher(hostPublisher));
        GuardedPublisher publisher = execution.publisher();
        executions.put(queryExecutionId, execution);
        Integer timeoutMs = options == null ? null
                : options.timeoutMs();
        ScheduledFuture<?> watchdog = timeoutMs == null
                || timeoutMs <= 0 ? null
                        : watchdogs.schedule(() -> execution.stop("TIMEOUT", "Query timed out after " + timeoutMs + " ms", logger), timeoutMs, TimeUnit.MILLISECONDS);
        try
        {
            // A parser per run: it keeps its position in fields
            List<ParsedCommand> commands = new CommandParser().parse(text);
            commands.forEach(policy::validate);

            Map<?, ?> state = engineState instanceof Map<?, ?> map ? map
                    : Map.of();
            String connectionId = resolveConnectionId(fileId, state);
            MongoClientCache.Handle handle = clients.get(connectionId);
            execution.useClient(handle.client());

            CommandRunner.Deadline deadline = CommandRunner.Deadline.in(timeoutMs);
            String intent = options == null ? null
                    : options.intent();
            if (INTENT_ESTIMATED_PLAN.equals(intent)
                    || INTENT_ACTUAL_PLAN.equals(intent))
            {
                runPlans(execution, handle, state, commands, INTENT_ACTUAL_PLAN.equals(intent), deadline, start, new ValueMapper(largeValues, queryExecutionId));
                return;
            }
            ValueMapper values = new ValueMapper(largeValues, queryExecutionId);
            long rowCount = 0;
            List<QueryOutputArtifact> plans = new ArrayList<>();
            for (ParsedCommand command : commands)
            {
                if (execution.isCancelled())
                {
                    return;
                }
                String database = resolveDatabase(command, state, handle.settings());
                recordUsage(connectionId, database, command.command());
                // An explain written by hand shows its reply as rows, and as a plan graph in the Plan output
                rowCount += runner.run(execution, handle.client(), database, command, new ResultSetWriter(publisher, values), deadline,
                        reply -> plans.add(planArtifact(reply, plans.size() + 1, "Query plan", command)));
            }
            if (!execution.isCancelled())
            {
                if (plans.isEmpty())
                {
                    publisher.completed(System.currentTimeMillis() - start, rowCount);
                }
                else
                {
                    publisher.completed(System.currentTimeMillis() - start, rowCount, List.of("rows", "plan"), plans, null);
                }
            }
        }
        catch (QueryValidationException e)
        {
            publisher.failed("VALIDATION", e.getMessage(), e.details());
        }
        catch (SecuritySessionClosedException e)
        {
            // The host maps this to SECURITY_SESSION_CLOSED and starts its vault-unlock flow
            throw e;
        }
        catch (MongoOperationTimeoutException | MongoExecutionTimeoutException e)
        {
            publisher.failed("TIMEOUT", "Query timed out: " + e.getMessage());
        }
        catch (MongoTimeoutException e)
        {
            publisher.failed("INTERNAL", "Could not reach the MongoDB server: " + e.getMessage(), ErrorMessages.buildErrorDetails(e));
        }
        catch (MongoSecurityException e)
        {
            publisher.failed("INTERNAL", "MongoDB authentication failed: " + e.getMessage(), ErrorMessages.buildErrorDetails(e));
        }
        catch (MongoCommandException e)
        {
            publisher.failed("INTERNAL", commandErrorMessage(e), ErrorMessages.buildErrorDetails(e));
        }
        catch (RuntimeException e)
        {
            if (!execution.isCancelled())
            {
                publisher.failed("INTERNAL", ErrorMessages.buildFailureMessage(e), ErrorMessages.buildErrorDetails(e));
            }
        }
        finally
        {
            if (watchdog != null)
            {
                watchdog.cancel(false);
            }
            executions.remove(queryExecutionId);
        }
    }

    /**
     * The problems a run of {@code text} would report before connecting: at most one, since parsing stops at the first. Each is
     * {@code { message, line, column }}, the position 1-based. Only problems with a position, which the editor can underline: an empty
     * file isn't an error while typing.
     */
    static List<Map<String, Object>> validate(String text)
    {
        try
        {
            new CommandParser().parse(text)
                    .forEach(new CommandPolicy()::validate);
            return List.of();
        }
        catch (QueryValidationException e)
        {
            if (e.line() <= 0)
            {
                return List.of();
            }
            Map<String, Object> problem = new LinkedHashMap<>();
            problem.put("message", e.getMessage());
            problem.putAll(e.details());
            return List.of(problem);
        }
    }

    @Override
    public void cancel(String queryExecutionId)
    {
        Execution execution = executions.get(queryExecutionId);
        if (execution != null)
        {
            execution.stop("CANCELLED", "Query was cancelled", logger);
        }
    }

    @Override
    public Object invoke(String fileId, String action, Object payload)
    {
        Map<?, ?> map = payload instanceof Map<?, ?> m ? m
                : Map.of();

        if (ACTION_TEST_CONNECTION.equals(action))
        {
            return testConnection(map.get("connection"));
        }
        if (ACTION_VALIDATE.equals(action))
        {
            return validate(map.get("text") instanceof String text ? text
                    : "");
        }

        Map<?, ?> state = map.get("engineState") instanceof Map<?, ?> s ? s
                : Map.of();
        Object explicitConnection = map.get(STATE_CONNECTION_ID);
        String connectionId = explicitConnection instanceof String id
                && !id.isBlank() ? id
                        : resolveConnectionId(fileId, state);
        MongoClient client = clients.get(connectionId)
                .client();

        return switch (action)
        {
            case ACTION_COLLECTION_COUNTS -> collectionCounts(client, requiredText(map, "database"));
            case ACTION_DOCUMENTS -> documentsById(client, requiredText(map, "database"), requiredText(map, "collection"), requiredText(map, "ids"));
            case ACTION_VALUES -> distinctValues(client, requiredText(map, "database"), requiredText(map, "collection"), requiredText(map, "field"), VALUE_SUGGESTION_EXACT_MAX_DOCUMENTS);
            case ACTION_PING -> {
                BsonDocument buildInfo = client.getDatabase("admin")
                        .runCommand(new BsonDocument("buildInfo", new BsonInt32(1)), BsonDocument.class);
                Map<String, Object> result = new LinkedHashMap<>();
                result.put("ok", true);
                result.put("version", buildInfo.getString("version")
                        .getValue());
                yield result;
            }
            default -> throw new IllegalArgumentException("Unknown MongoDB action: " + action);
        };
    }

    /**
     * Tests a connection definition from the settings editor (possibly unsaved). Returns {@code { ok: true, version }} or {@code { ok: false, message }}, never throws for connection problems, so the
     * editor can show the reason inline. A locked vault still propagates so the host can prompt for unlock.
     */
    private Map<String, Object> testConnection(Object connection)
    {
        Map<String, Object> result = new LinkedHashMap<>();
        List<MongoConnectionSettings> parsed = MongoConnectionSettings.parseList(connection == null ? null
                : List.of(connection));
        if (parsed.isEmpty())
        {
            result.put("ok", false);
            result.put("message", "Hosts are required");
            return result;
        }
        try
        {
            result.put("version", clients.testConnection(parsed.get(0)));
            result.put("ok", true);
        }
        catch (SecuritySessionClosedException e)
        {
            throw e;
        }
        catch (QueryValidationException | MongoException | IllegalArgumentException e)
        {
            result.put("ok", false);
            result.put("message", e instanceof MongoCommandException command ? commandErrorMessage(command)
                    : e.getMessage());
        }
        return result;
    }

    /**
     * The estimated document count of each collection and time-series collection of a database, by name: the metadata-based estimate, cheap on large collections. A collection the user cannot count
     * is left out, and views have none.
     */
    static Map<String, Long> collectionCounts(MongoClient client, String database)
    {
        MongoDatabase db = client.getDatabase(database);
        Map<String, Long> result = new LinkedHashMap<>();
        for (BsonDocument info : db.listCollections(BsonDocument.class))
        {
            String name = info.getString("name")
                    .getValue();
            String type = info.getString("type", new BsonString("collection"))
                    .getValue();
            if (!"collection".equals(type)
                    && !"timeseries".equals(type))
            {
                continue;
            }
            try
            {
                result.put(name, db.getCollection(name)
                        .estimatedDocumentCount());
            }
            catch (MongoException e)
            {
                // Count is a convenience; a collection the user cannot count is still listed
            }
        }
        return result;
    }

    /**
     * Tells the metadata cache that a query used a collection, so it keeps its fields fresh: the collection a command names ({@code find}, {@code aggregate}, {@code count}...), also inside a
     * hand-written {@code explain}. Nothing for database-wide commands ({@code aggregate: 1}, {@code dbStats}), and nothing for a name the cache doesn't list as a collection of the database (a
     * typo, or a user name in {@code usersInfo}): usage is stored, and would keep crawling a collection that isn't there.
     */
    private void recordUsage(String connectionId, String database, BsonDocument command)
    {
        String collection = collectionOf(command);
        if (metadata == null
                || collection == null
                || collection.isEmpty())
        {
            return;
        }
        MongoMetadataCrawler.recordUsage(metadata, connectionId, database, collection);
    }

    /** The collection a command runs on: the value of its first key when that is a name. */
    static String collectionOf(BsonDocument command)
    {
        if (command.isEmpty())
        {
            return null;
        }
        String name = command.getFirstKey();
        BsonValue value = command.get(name);
        if ("explain".equals(name)
                && value.isDocument())
        {
            return collectionOf(value.asDocument());
        }
        return value.isString() ? value.asString()
                .getValue()
                : null;
    }

    /**
     * Value suggestions for the query bar's filter: the distinct values of a field (array elements counted one by one, like {@code distinct}) as {@code { values: [{ type, text }], complete, sampled?
     * }}. Collections over {@code exactMaxDocuments} documents are read through a random sample of {@value #VALUE_SUGGESTION_SAMPLE_SIZE} documents, given as {@code sampled}, so rare values may be
     * missing; views and time-series collections are always read in full, since sampling them still runs their whole pipeline. {@code complete} is false, and the list empty, when there are more than
     * {@value #VALUE_SUGGESTION_LIMIT} values or the server gives up after {@value #VALUE_SUGGESTION_MAX_TIME_MS} ms. Only values the filter can type in are listed (text, numbers, dates, ObjectIds,
     * booleans), sorted by type and then by value.
     */
    static Map<String, Object> distinctValues(MongoClient client, String database, String collection, String field, long exactMaxDocuments)
    {
        if (field.startsWith("$"))
        {
            throw new IllegalArgumentException("Not a field path: " + field);
        }
        MongoDatabase db = client.getDatabase(database);
        BsonDocument info = db.listCollections(BsonDocument.class)
                .filter(new BsonDocument("name", new BsonString(collection)))
                .first();
        boolean plainCollection = info != null
                && "collection".equals(info.getString("type", new BsonString("collection"))
                        .getValue());
        boolean sample = plainCollection
                && db.getCollection(collection)
                        .estimatedDocumentCount() > exactMaxDocuments;
        BsonString path = new BsonString("$" + field);
        List<BsonDocument> pipeline = new ArrayList<>();
        if (sample)
        {
            pipeline.add(new BsonDocument("$sample", new BsonDocument("size", new BsonInt32(VALUE_SUGGESTION_SAMPLE_SIZE))));
        }
        pipeline.add(new BsonDocument("$unwind", path));
        pipeline.add(new BsonDocument("$group", new BsonDocument("_id", path)));
        pipeline.add(new BsonDocument("$limit", new BsonInt32(VALUE_SUGGESTION_LIMIT + 1)));
        Map<String, Object> result = new LinkedHashMap<>();
        if (sample)
        {
            result.put("sampled", VALUE_SUGGESTION_SAMPLE_SIZE);
        }
        List<BsonDocument> groups;
        try
        {
            groups = client.getDatabase(database)
                    .getCollection(collection, BsonDocument.class)
                    .aggregate(pipeline)
                    .maxTime(VALUE_SUGGESTION_MAX_TIME_MS, TimeUnit.MILLISECONDS)
                    .into(new ArrayList<>());
        }
        catch (MongoExecutionTimeoutException e)
        {
            result.put("values", List.of());
            result.put("complete", false);
            return result;
        }
        boolean complete = groups.size() <= VALUE_SUGGESTION_LIMIT;
        List<Map<String, Object>> values = new ArrayList<>();
        if (complete)
        {
            for (BsonDocument group : groups)
            {
                Map<String, Object> value = suggestion(group.get("_id"));
                if (value != null)
                {
                    values.add(value);
                }
            }
            values.sort(Comparator.<Map<String, Object>, String>comparing(v -> (String) v.get("type"))
                    .thenComparing(MongoQueryEngineProvider::compareSuggestionText));
        }
        result.put("values", values);
        result.put("complete", complete);
        return result;
    }

    /**
     * Whole documents by {@code _id}, for the grid's "Copy document": {@code ids} is an Extended JSON array of {@code _id} values. Returns relaxed Extended JSON text per document, indented, in the
     * order of {@code ids}; ids that match nothing are left out.
     */
    static List<String> documentsById(MongoClient client, String database, String collection, String ids)
    {
        BsonArray idArray = BsonDocument.parse("{ \"ids\": " + ids + " }")
                .getArray("ids");
        if (idArray.size() > DOCUMENTS_LIMIT)
        {
            throw new IllegalArgumentException("At most " + DOCUMENTS_LIMIT + " documents can be copied at once");
        }
        Map<Object, BsonDocument> byId = new java.util.HashMap<>();
        client.getDatabase(database)
                .getCollection(collection, BsonDocument.class)
                .find(new BsonDocument("_id", new BsonDocument("$in", idArray)))
                .maxTime(DOCUMENTS_MAX_TIME_MS, TimeUnit.MILLISECONDS)
                .forEach(document -> byId.put(idKey(document.get("_id")), document));
        JsonWriterSettings indented = JsonWriterSettings.builder()
                .outputMode(JsonMode.RELAXED)
                .indent(true)
                .build();
        List<String> result = new ArrayList<>();
        for (BsonValue id : idArray)
        {
            BsonDocument document = byId.remove(idKey(id));
            if (document != null)
            {
                result.add(document.toJson(indented));
            }
        }
        return result;
    }

    /** Numbers match across int, long, double and decimal, as they do in the {@code $in} query. */
    private static Object idKey(BsonValue id)
    {
        if (id.isNumber()
                || id.isDecimal128())
        {
            java.math.BigDecimal number = id.isDecimal128() ? id.asDecimal128()
                    .getValue()
                    .bigDecimalValue()
                    : new java.math.BigDecimal(id.isDouble() ? Double.toString(id.asDouble()
                            .getValue())
                            : Long.toString(id.asNumber()
                                    .longValue()));
            return "number:" + number.stripTrailingZeros()
                    .toPlainString();
        }
        return id;
    }

    /** {@code { type, text }} with {@code type} a {@code $type} name, or null for values the filter cannot type in. */
    private static Map<String, Object> suggestion(BsonValue value)
    {
        String type;
        String text;
        switch (value.getBsonType())
        {
            case STRING -> {
                type = "string";
                text = value.asString()
                        .getValue();
            }
            case INT32 -> {
                type = "int";
                text = Integer.toString(value.asInt32()
                        .getValue());
            }
            case INT64 -> {
                type = "long";
                text = Long.toString(value.asInt64()
                        .getValue());
            }
            case DOUBLE -> {
                type = "double";
                double d = value.asDouble()
                        .getValue();
                if (!Double.isFinite(d))
                {
                    return null;
                }
                text = d == Math.rint(d)
                        && Math.abs(d) < 1e15 ? Long.toString((long) d)
                                : Double.toString(d);
            }
            case DECIMAL128 -> {
                type = "decimal";
                text = value.asDecimal128()
                        .getValue()
                        .toString();
            }
            case DATE_TIME -> {
                type = "date";
                text = java.time.Instant.ofEpochMilli(value.asDateTime()
                        .getValue())
                        .toString();
            }
            case OBJECT_ID -> {
                type = "objectId";
                text = value.asObjectId()
                        .getValue()
                        .toHexString();
            }
            case BOOLEAN -> {
                type = "bool";
                text = Boolean.toString(value.asBoolean()
                        .getValue());
            }
            default -> {
                return null;
            }
        }
        Map<String, Object> result = new LinkedHashMap<>();
        result.put("type", type);
        result.put("text", text);
        return result;
    }

    /** Numbers in numeric order, everything else by text. */
    private static int compareSuggestionText(Map<String, Object> a, Map<String, Object> b)
    {
        String x = (String) a.get("text");
        String y = (String) b.get("text");
        if (switch ((String) a.get("type"))
        {
            case "int", "long", "double", "decimal" -> true;
            default -> false;
        })
        {
            return new java.math.BigDecimal(x).compareTo(new java.math.BigDecimal(y));
        }
        return x.compareTo(y);
    }

    /**
     * The Estimated Plan / Actual Plan buttons: each statement is explained instead of run ({@code queryPlanner}, or {@code executionStats}, which runs the query on the server but returns only the
     * plan with its counts), and its plan goes to the Plan output as a graph. The explain reply itself is also a result row, like a hand-written explain, to read or copy as JSON (the host still opens
     * the Plan output). Statements that have no plan are listed in the output.
     */
    private void runPlans(Execution execution, MongoClientCache.Handle handle, Map<?, ?> state, List<ParsedCommand> commands, boolean actual, CommandRunner.Deadline deadline, long start,
            ValueMapper values)
    {
        GuardedPublisher publisher = execution.publisher();
        String verbosity = actual ? "executionStats"
                : "queryPlanner";
        String title = actual ? "Actual plan"
                : "Estimated plan";
        List<QueryOutputArtifact> plans = new ArrayList<>();
        List<OutputEvent> notes = new ArrayList<>();
        for (ParsedCommand command : commands)
        {
            if (execution.isCancelled())
            {
                return;
            }
            String name = explainedName(command);
            if (!CommandRunner.EXPLAINABLE.contains(name))
            {
                notes.add(new OutputEvent(OutputSeverity.INFO, "Line " + command.line() + ": " + name + " has no query plan. Plans are shown for find, aggregate, count and distinct."));
                continue;
            }
            BsonDocument reply = runner.explain(execution, handle.client(), resolveDatabase(command, state, handle.settings()), command, verbosity, deadline);
            if (reply == null)
            {
                return;
            }
            plans.add(planArtifact(reply, plans.size() + 1, title, command));
            ResultSetWriter writer = new ResultSetWriter(publisher, values);
            List<BsonDocument> rows = List.of(CommandRunner.replyRow(reply));
            writer.start(rows, false);
            writer.write(rows);
        }
        if (!notes.isEmpty())
        {
            publisher.resultSetRows(List.of(), notes);
        }
        if (execution.isCancelled())
        {
            return;
        }
        long duration = System.currentTimeMillis() - start;
        if (plans.isEmpty())
        {
            publisher.completed(duration, 0);
        }
        else
        {
            publisher.completed(duration, plans.size(), List.of("rows", "plan"), plans, null);
        }
    }

    /** The command an {@code explain} is about, or the command itself. */
    private static String explainedName(ParsedCommand command)
    {
        if ("explain".equals(command.name())
                && command.command()
                        .get("explain") instanceof BsonDocument inner
                && !inner.isEmpty())
        {
            return inner.getFirstKey();
        }
        return command.name();
    }

    private static QueryOutputArtifact planArtifact(BsonDocument explainReply, int index, String prefix, ParsedCommand command)
    {
        BsonDocument subject = "explain".equals(command.name())
                && command.command()
                        .get("explain") instanceof BsonDocument inner ? inner
                                : command.command();
        String name = subject.isEmpty() ? "command"
                : subject.getFirstKey();
        BsonValue target = subject.get(name);
        String title = prefix + ": "
                       + name
                       + (target != null
                               && target.isString()
                                       ? " " + target.asString()
                                               .getValue()
                                       : "");
        String id = "mongodb-plan-" + index;
        return new QueryOutputArtifact(id, "plan", "graph", title, ExplainGraph.convert(explainReply, id, title));
    }

    private static String requiredText(Map<?, ?> payload, String key)
    {
        if (payload.get(key) instanceof String value
                && !value.isBlank())
        {
            return value;
        }
        throw new IllegalArgumentException("\"" + key + "\" is required");
    }

    /** Cancels everything still running and stops the timeout watchdog. Used when the plugin is deactivated. */
    void shutdown()
    {
        List.copyOf(executions.keySet())
                .forEach(this::cancel);
        watchdogs.shutdownNow();
    }

    private String resolveConnectionId(String fileId, Map<?, ?> state)
    {
        if (state.get(STATE_CONNECTION_ID) instanceof String id
                && !id.isBlank())
        {
            return id;
        }
        String bound = fileConnections.connectionId(fileId);
        if (bound != null)
        {
            return bound;
        }
        throw new QueryValidationException("No MongoDB connection is selected for this file");
    }

    /** {@code $db} in the command, then the file's selected database, then the connection's default database. */
    private static String resolveDatabase(ParsedCommand command, Map<?, ?> state, MongoConnectionSettings settings)
    {
        if (command.database() != null)
        {
            return command.database();
        }
        String name = command.name();
        if ("listDatabases".equals(name))
        {
            return "admin";
        }
        if (state.get(STATE_DATABASE) instanceof String database
                && !database.isBlank())
        {
            return database;
        }
        if (settings.defaultDatabase() != null)
        {
            return settings.defaultDatabase();
        }
        if ("ping".equals(name)
                || "buildInfo".equals(name))
        {
            return "admin";
        }
        throw new QueryValidationException("No database selected. Choose a database for this file, set a default database on the connection, or add \"$db\" to the command", command.line(),
                command.column());
    }

    private static String commandErrorMessage(MongoException e)
    {
        if (e instanceof MongoCommandException command)
        {
            return command.getErrorMessage() + " (" + command.getErrorCodeName() + ", code " + command.getErrorCode() + ")";
        }
        return e.getMessage();
    }
}
