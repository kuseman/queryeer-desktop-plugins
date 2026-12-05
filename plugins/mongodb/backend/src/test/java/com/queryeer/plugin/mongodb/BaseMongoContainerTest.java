package com.queryeer.plugin.mongodb;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.junit.jupiter.api.Assumptions.assumeTrue;

import java.io.StringWriter;
import java.lang.reflect.Proxy;
import java.net.URI;
import java.time.Duration;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;

import org.bson.Document;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.TestInstance;
import org.testcontainers.DockerClientFactory;
import org.testcontainers.containers.GenericContainer;
import org.testcontainers.containers.wait.strategy.Wait;
import org.testcontainers.utility.DockerImageName;

import com.mongodb.MongoException;
import com.mongodb.client.MongoClient;
import com.mongodb.client.MongoClients;
import com.mongodb.client.MongoCollection;
import com.mongodb.client.model.CreateCollectionOptions;
import com.mongodb.client.model.TimeSeriesOptions;
import com.mongodb.client.model.ValidationAction;
import com.mongodb.client.model.ValidationOptions;
import com.queryeer.backend.api.ConfigService;
import com.queryeer.backend.api.FileSession;
import com.queryeer.backend.api.LargeValueStore;
import com.queryeer.backend.api.LoggerService;
import com.queryeer.backend.api.OutputSeverity;
import com.queryeer.backend.api.SecuritySessionClosedException;
import com.queryeer.backend.api.SettingsModule;
import com.queryeer.backend.api.metadata.MetadataCache;
import com.queryeer.backend.api.metadata.MetadataNode;
import com.queryeer.backend.contract.query.QueryExecuteOptions;
import com.queryeer.backend.queryengine.payloadbuilder.PayloadbuilderCatalogSqlEditorServices;

import se.kuseman.payloadbuilder.core.JsonOutputWriter;
import se.kuseman.payloadbuilder.core.Payloadbuilder;
import se.kuseman.payloadbuilder.core.QueryResult;
import se.kuseman.payloadbuilder.core.catalog.CatalogRegistry;
import se.kuseman.payloadbuilder.core.execution.QuerySession;

/**
 * Runs the provider against a real MongoDB server. Skipped when Docker is not available. Each supported server version has a subclass that names its image (e.g. {@link Mongo80ContainerTest}); every
 * test here runs against each of them.
 */
@TestInstance(TestInstance.Lifecycle.PER_CLASS)
abstract class BaseMongoContainerTest
{
    private static final String SLOW_STAGE_TEMPLATE = """
            { "$addFields": { "slow": { "$function": {
                "body": "function() { var s = Date.now(); while (Date.now() - s < %d) {} return 1; }",
                "args": [], "lang": "js" } } } }
            """;

    private final String image;
    private GenericContainer<?> mongo;
    private MongoClient seedClient;
    private String hosts;

    private MongoQueryEngineProvider provider;
    private FileConnections fileConnections;
    private MongoClientCache clientCache;
    private LoggerService logger;

    /** @param image the MongoDB image to test against, with an exact version, e.g. {@code mongo:8.0.38} */
    BaseMongoContainerTest(String image)
    {
        this.image = image;
    }

    @SuppressWarnings("resource")
    @BeforeAll
    void startMongo()
    {
        assumeTrue(DockerClientFactory.instance()
                .isDockerAvailable(), "Docker is not available");
        // The server's own output is the only way to tell why a start failed on CI. Testcontainers removes a container that fails to start, so collect it as it runs
        StringBuffer log = new StringBuffer();
        // An open port is not enough: wait until mongod says it accepts connections, as Testcontainers' MongoDB module does
        mongo = new GenericContainer<>(DockerImageName.parse(image)).withExposedPorts(27017)
                .withLogConsumer(frame -> log.append(frame.getUtf8String()))
                .waitingFor(Wait.forLogMessage("(?i).*waiting for connections.*", 1)
                        .withStartupTimeout(Duration.ofMinutes(2)));
        try
        {
            mongo.start();
        }
        catch (RuntimeException e)
        {
            throw new IllegalStateException(image + " did not start. Container log:\n" + log, e);
        }
        hosts = mongo.getHost() + ":" + mongo.getMappedPort(27017);
        seedClient = MongoClients.create("mongodb://" + hosts);
        try
        {
            seedClient.getDatabase("admin")
                    .runCommand(new Document("ping", 1));
        }
        catch (MongoException e)
        {
            throw new IllegalStateException(image + " does not answer at " + hosts + " (container running: " + mongo.isRunning() + "). Container log:\n" + log, e);
        }

        seedClient.getDatabase("shop")
                .getCollection("orders")
                .insertMany(List.of(Document.parse("{ \"_id\": 1, \"status\": \"open\", \"total\": 10, \"customer\": { \"name\": \"A\" } }"),
                        Document.parse("{ \"_id\": 2, \"status\": \"closed\", \"total\": 20, \"customer\": { \"name\": \"B\" } }"),
                        Document.parse("{ \"_id\": 3, \"status\": \"open\", \"total\": 30, \"note\": \"late\" }"), Document.parse("{ \"_id\": 4, \"status\": \"open\", \"total\": 40 }"),
                        Document.parse("{ \"_id\": 5, \"status\": \"closed\", \"total\": 50, \"tags\": [\"x\"] }")));
        seedClient.getDatabase("other")
                .getCollection("things")
                .insertOne(Document.parse("{ \"_id\": \"t1\", \"kind\": \"other\" }"));
    }

    @Test
    void payloadbuilderQueriesThroughThePluginsCatalogAndConnection()
    {
        // The plugin's mongodb catalog with payloadbuilder's catalog code and this plugin's driver: catches a driver upgrade that breaks the catalog
        PayloadbuilderMongoCatalogProvider catalogProvider = new PayloadbuilderMongoCatalogProvider(clientCache, null);
        CatalogRegistry registry = new CatalogRegistry();
        registry.registerCatalog("mongo", catalogProvider.createCatalog());
        QuerySession session = new QuerySession(registry);
        catalogProvider.injectProperties(session, "mongo", Map.of("connectionId", "local"));

        QueryResult result = Payloadbuilder.compile(session, "select x._id, x.total from mongo#shop.orders x where x.status = 'open' order by x._id")
                .execute(session);
        StringWriter json = new StringWriter();
        JsonOutputWriter writer = new JsonOutputWriter(json);
        while (result.hasMoreResults())
        {
            result.writeResult(writer);
        }
        writer.close();

        // One JSON object per row
        assertEquals("{\"_id\":1,\"total\":10}{\"_id\":3,\"total\":30}{\"_id\":4,\"total\":40}", json.toString()
                .replaceAll("\s", ""));
    }

    @Test
    void sqlCompletionGetsTheSampledFieldsOfACollection()
    {
        PayloadbuilderMongoCatalogProvider catalogProvider = new PayloadbuilderMongoCatalogProvider(clientCache, null);

        List<PayloadbuilderCatalogSqlEditorServices.TableColumn> columns = catalogProvider.sampledColumns(columnsRequest(Map.of("connectionId", "local"), "shop.orders"));

        Map<String, PayloadbuilderCatalogSqlEditorServices.TableColumn> byName = new LinkedHashMap<>();
        columns.forEach(column -> byName.put(column.name(), column));
        assertEquals(List.of("_id", "status", "total", "customer", "customer.name", "note", "tags"), new ArrayList<>(byName.keySet()));
        assertEquals(new PayloadbuilderCatalogSqlEditorServices.TableColumn("total", "int", "In all 5 sampled documents"), byName.get("total"));
        assertEquals(new PayloadbuilderCatalogSqlEditorServices.TableColumn("customer.name", "string", "In 40% of 5 sampled documents"), byName.get("customer.name"));
        assertEquals("array", byName.get("tags")
                .type());
        // Nothing to sample without a connection or a database.collection name
        assertEquals(List.of(), catalogProvider.sampledColumns(columnsRequest(Map.of(), "shop.orders")));
        assertEquals(List.of(), catalogProvider.sampledColumns(columnsRequest(Map.of("connectionId", "local"), "orders")));
    }

    private static PayloadbuilderCatalogSqlEditorServices.TableColumnsRequest columnsRequest(Map<String, Object> properties, String table)
    {
        return new PayloadbuilderCatalogSqlEditorServices.TableColumnsRequest("mongo", PayloadbuilderMongoCatalogProvider.CATALOG_ID, properties, null, null, null, table);
    }

    @AfterAll
    void stopMongo()
    {
        if (seedClient != null)
        {
            seedClient.close();
        }
        if (mongo != null)
        {
            mongo.stop();
        }
    }

    @BeforeEach
    void createProvider()
    {
        List<Map<String, Object>> connections = new ArrayList<>();
        connections.add(Map.of("connectionId", "local", "hosts", hosts, "defaultDatabase", "shop"));
        connections.add(Map.of("connectionId", "nodefault", "hosts", hosts));
        connections.add(Map.of("connectionId", "locked", "hosts", hosts, "username", "user", "password", Map.of("secretRef", "locked")));
        connections.add(Map.of("connectionId", "disabled", "hosts", hosts, "enabled", false));
        ConfigService config = new FakeConfig(new SettingsModule(MongoConnectionSettings.MODULE_ID, 1, "now", Map.of(MongoConnectionSettings.CONNECTIONS_SETTING_ID, connections)));

        logger = new LoggerService()
        {
            @Override
            public void info(String message)
            {
            }

            @Override
            public void warn(String message)
            {
            }

            @Override
            public void error(String message, Throwable error)
            {
            }
        };
        fileConnections = new FileConnections();
        clientCache = new MongoClientCache(config, logger);
        provider = new MongoQueryEngineProvider(clientCache, fileConnections, LargeValueStore.inlineOnly(), null, logger);
    }

    @Test
    void findStreamsAllBatchesAndCollectsLateKeysInExtraColumn()
    {
        RecordingPublisher publisher = execute("{ \"find\": \"orders\", \"sort\": { \"_id\": 1 }, \"batchSize\": 2 }", local());

        assertEquals(List.of("completed"), publisher.terminalEvents);
        RecordingPublisher.ResultSet result = publisher.resultSet(0);
        assertEquals(List.of("_id", "status", "total", "customer", "$extra"), result.columns());
        assertEquals(List.of("int", "string", "int", "object", "object"), result.types());
        assertEquals(5, result.rows()
                .size());
        assertEquals(5L, publisher.completedRowCount);
        assertEquals(Arrays.asList(1, "open", 10, "{\"name\": \"A\"}", null), new ArrayList<>(result.rows()
                .get(0)));
        assertEquals("{\"note\": \"late\"}", result.rows()
                .get(2)
                .get(4));
        assertNull(result.rows()
                .get(2)
                .get(3));
    }

    @Test
    void executesShellStatementsMixedWithJsonCommands()
    {
        RecordingPublisher publisher = execute("""
                // Shell and JSON in one file: one result set per statement
                db.orders.find({ status: 'open' }, { _id: 1, total: 1 }).sort({ total: -1 }).limit(2)
                { "count": "orders", "query": { "status": "closed" } }
                db.orders.aggregate([
                  { $group: { _id: '$status', sum: { $sum: '$total' } } },
                  { $sort: { _id: 1 } }
                ]);
                db.orders.countDocuments({ total: { $gte: 30 } })
                db.orders.distinct('status')
                db.getSiblingDB('other').things.findOne()
                """, local());

        assertEquals(List.of("completed"), publisher.terminalEvents, String.valueOf(publisher.errorMessage));
        assertEquals(6, publisher.resultSets.size());
        assertEquals(List.of(Arrays.asList(4, 40), Arrays.asList(3, 30)), publisher.resultSet(0)
                .rows(), "open orders by total, highest first");
        assertEquals(2, ((Number) publisher.resultSet(1)
                .rows()
                .get(0)
                .get(0)).intValue(), "count of closed orders");
        assertEquals(List.of(Arrays.asList("closed", 70), Arrays.asList("open", 80)), publisher.resultSet(2)
                .rows());
        assertEquals(3, ((Number) publisher.resultSet(3)
                .rows()
                .get(0)
                .get(0)).intValue(), "countDocuments gives a number, as in mongosh");
        assertEquals(List.of(List.of("closed"), List.of("open")), publisher.resultSet(4)
                .rows());
        assertEquals(List.of(Arrays.asList("t1", "other")), publisher.resultSet(5)
                .rows(), "getSiblingDB reads another database");
    }

    @Test
    void reportsShellStatementErrorsAsValidationWithPosition()
    {
        RecordingPublisher write = execute("db.orders.find()\n\n  db.orders.deleteMany({})", local());
        assertEquals(List.of("failed:VALIDATION"), write.terminalEvents);
        assertTrue(write.errorMessage.startsWith("db.orders.deleteMany() writes data and is not allowed"), write.errorMessage);
        assertEquals(3, write.errorDetails.get("line"));
        assertEquals(13, write.errorDetails.get("column"));
        assertEquals(List.of(), write.resultSets, "nothing runs when any statement is invalid");

        RecordingPublisher script = execute("db.orders.find().forEach(d => print(d))", local());
        assertEquals(List.of("failed:VALIDATION"), script.terminalEvents);
        assertTrue(script.errorMessage.contains("not run as JavaScript"), script.errorMessage);
    }

    @Test
    void warnsWhenAnEmptyResultComesFromAMissingCollection()
    {
        RecordingPublisher typo = execute("{ \"find\": \"order\", \"filter\": {} }", local());
        assertEquals(List.of("completed"), typo.terminalEvents);
        assertEquals(1, typo.messages.size());
        assertEquals(OutputSeverity.WARNING, typo.messages.get(0)
                .severity());
        assertEquals("Collection 'order' does not exist in database 'shop', so find returned nothing (MongoDB does not report missing collections as errors)." + " Did you mean 'orders'?",
                typo.messages.get(0)
                        .message());

        RecordingPublisher count = execute("{ \"count\": \"nothing_like_it\" }", local());
        assertEquals(1, count.messages.size());
        assertTrue(count.messages.get(0)
                .message()
                .endsWith("(MongoDB does not report missing collections as errors)."), "no suggestion when nothing is close");

        RecordingPublisher noMatch = execute("{ \"find\": \"orders\", \"filter\": { \"status\": \"none\" } }", local());
        assertEquals(List.of(), noMatch.messages, "an existing collection with no matches is not a problem");
        RecordingPublisher distinct = execute("{ \"distinct\": \"orders\", \"key\": \"nope\" }", local());
        assertEquals(List.of(), distinct.messages);
    }

    @Test
    void singleBatchHasNoExtraColumn()
    {
        RecordingPublisher publisher = execute("{ \"find\": \"orders\", \"filter\": { \"_id\": { \"$lte\": 2 } } }", local());

        assertEquals(List.of("_id", "status", "total", "customer"), publisher.resultSet(0)
                .columns());
        assertEquals(2, publisher.totalRows());
    }

    @Test
    void severalCommandsProduceSeveralResultSets()
    {
        RecordingPublisher publisher = execute("""
                { "count": "orders" }
                { "distinct": "orders", "key": "status" }
                { "aggregate": "orders", "pipeline": [ { "$group": { "_id": "$status", "sum": { "$sum": "$total" } } }, { "$sort": { "_id": 1 } } ], "cursor": {} }
                """, local());

        assertEquals(List.of("completed"), publisher.terminalEvents);
        assertEquals(3, publisher.resultSets.size());

        RecordingPublisher.ResultSet count = publisher.resultSet(0);
        assertEquals(5, count.rows()
                .get(0)
                .get(count.columns()
                        .indexOf("n")));
        assertEquals(List.of("n"), count.columns());

        RecordingPublisher.ResultSet distinct = publisher.resultSet(1);
        assertEquals(List.of("value"), distinct.columns());
        assertEquals(List.of(List.of("closed"), List.of("open")), distinct.rows()
                .stream()
                .map(ArrayList::new)
                .sorted((a, b) -> a.get(0)
                        .toString()
                        .compareTo(b.get(0)
                                .toString()))
                .toList());

        RecordingPublisher.ResultSet grouped = publisher.resultSet(2);
        assertEquals(List.of(List.of("closed", 70), List.of("open", 80)), grouped.rows()
                .stream()
                .map(ArrayList::new)
                .toList());
    }

    @Test
    void dbKeyOverridesSelectedDatabase()
    {
        Map<String, Object> state = new HashMap<>(local());
        state.put("database", "shop");

        RecordingPublisher publisher = execute("{ \"find\": \"things\", \"$db\": \"other\" }", state);

        assertEquals(List.of("completed"), publisher.terminalEvents);
        assertEquals("t1", publisher.resultSet(0)
                .rows()
                .get(0)
                .get(0));
    }

    @Test
    void selectedDatabaseOverridesConnectionDefault()
    {
        Map<String, Object> state = new HashMap<>(local());
        state.put("database", "other");

        RecordingPublisher publisher = execute("{ \"count\": \"things\" }", state);

        RecordingPublisher.ResultSet count = publisher.resultSet(0);
        assertEquals(1, count.rows()
                .get(0)
                .get(count.columns()
                        .indexOf("n")));
    }

    @Test
    void listDatabasesReturnsOneRowPerDatabase()
    {
        RecordingPublisher publisher = execute("{ \"listDatabases\": 1, \"nameOnly\": true }", local());

        List<Object> names = publisher.resultSet(0)
                .rows()
                .stream()
                .map(row -> row.get(0))
                .toList();
        assertTrue(names.containsAll(List.of("shop", "other")));
    }

    @Test
    void disallowedCommandIsRejectedBeforeReachingTheServer()
    {
        RecordingPublisher publisher = execute("{ \"count\": \"orders\" }\n{ \"delete\": \"orders\", \"deletes\": [ { \"q\": {}, \"limit\": 0 } ] }", local());

        assertEquals(List.of("failed:VALIDATION"), publisher.terminalEvents);
        assertEquals(2, publisher.errorDetails.get("line"));
        assertTrue(publisher.resultSets.isEmpty(), "nothing may run when any command is rejected");
        assertEquals(5, seedClient.getDatabase("shop")
                .getCollection("orders")
                .countDocuments());
    }

    @Test
    void parseErrorIsValidationWithPosition()
    {
        RecordingPublisher publisher = execute("\n  { \"find\": orders }", local());

        assertEquals(List.of("failed:VALIDATION"), publisher.terminalEvents);
        assertEquals(2, publisher.errorDetails.get("line"));
        assertEquals(3, publisher.errorDetails.get("column"));
    }

    @Test
    void serverErrorIsReportedWithServerMessage()
    {
        RecordingPublisher publisher = execute("{ \"find\": \"orders\", \"filter\": { \"$foo\": 1 } }", local());

        assertEquals(List.of("failed:INTERNAL"), publisher.terminalEvents);
        assertTrue(publisher.errorMessage.contains("$foo"), publisher.errorMessage);
    }

    @Test
    void timeoutIsReportedAsTimeout()
    {
        String text = "{ \"aggregate\": \"orders\", \"pipeline\": [ { \"$match\": { \"_id\": 1 } }, " + SLOW_STAGE_TEMPLATE.formatted(5000) + " ], \"cursor\": {} }";
        long start = System.nanoTime();

        RecordingPublisher publisher = new RecordingPublisher();
        provider.execute("qx-timeout", "file-1", text, local(), new QueryExecuteOptions(null, 500, null, null, null), publisher);

        assertEquals(List.of("failed:TIMEOUT"), publisher.terminalEvents);
        assertTrue(TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - start) < 4000, "timeout must not wait for the server operation to finish");
    }

    @Test
    void multiBatchCursorCompletesWhenTimeoutIsSet()
    {
        // Regression: the driver timeout must not be applied to getMore (the server rejects maxTimeMS there)
        RecordingPublisher publisher = new RecordingPublisher();
        provider.execute("qx-timeout-batches", "file-1", "{ \"find\": \"orders\", \"batchSize\": 2 }", local(), new QueryExecuteOptions(null, 15000, null, null, null), publisher);

        assertEquals(List.of("completed"), publisher.terminalEvents, String.valueOf(publisher.errorMessage));
        assertEquals(5, publisher.totalRows());
    }

    @Test
    void timeoutAppliesAcrossBatches()
    {
        String text = "{ \"aggregate\": \"orders\", \"pipeline\": [ { \"$sort\": { \"_id\": 1 } }, " + SLOW_STAGE_TEMPLATE.formatted(400) + " ], \"cursor\": { \"batchSize\": 1 } }";
        long start = System.nanoTime();

        RecordingPublisher publisher = new RecordingPublisher();
        provider.execute("qx-timeout-across", "file-1", text, local(), new QueryExecuteOptions(null, 1000, null, null, null), publisher);

        assertEquals(List.of("failed:TIMEOUT"), publisher.terminalEvents, String.valueOf(publisher.errorMessage));
        assertTrue(publisher.totalRows() < 5);
        assertTrue(TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - start) < 2500);
    }

    @Test
    void cancelDuringStreamingStopsAndReportsCancelled()
    {
        AtomicBoolean cancelled = new AtomicBoolean();
        RecordingPublisher publisher = new RecordingPublisher();
        publisher.onRows(_ ->
        {
            if (cancelled.compareAndSet(false, true))
            {
                provider.cancel("qx-cancel");
            }
        });

        provider.execute("qx-cancel", "file-1", "{ \"find\": \"orders\", \"sort\": { \"_id\": 1 }, \"batchSize\": 1 }", local(), null, publisher);

        assertEquals(List.of("failed:CANCELLED"), publisher.terminalEvents);
        assertTrue(publisher.totalRows() < 5);
    }

    @Test
    void cancelKillsSlowServerOperation() throws Exception
    {
        String text = "{ \"aggregate\": \"orders\", \"pipeline\": [ { \"$match\": { \"_id\": 1 } }, " + SLOW_STAGE_TEMPLATE.formatted(15000) + " ], \"cursor\": {} }";
        RecordingPublisher publisher = new RecordingPublisher();
        Thread executing = Thread.ofPlatform()
                .start(() -> provider.execute("qx-slow", "file-1", text, local(), null, publisher));

        waitForServerOperation("qx-slow");
        long start = System.nanoTime();
        provider.cancel("qx-slow");

        assertTrue(publisher.awaitTerminal(1, TimeUnit.SECONDS));
        assertEquals(List.of("failed:CANCELLED"), publisher.terminalEvents);
        executing.join(TimeUnit.SECONDS.toMillis(10));
        assertFalse(executing.isAlive(), "the executing thread must end once the server operation is killed");
        assertTrue(TimeUnit.NANOSECONDS.toSeconds(System.nanoTime() - start) < 10, "killOp should stop the 15s operation early");
        assertFalse(serverOperationRunning("qx-slow"));
    }

    @Test
    void missingConnectionIsValidation()
    {
        RecordingPublisher publisher = execute("{ \"ping\": 1 }", Map.of());

        assertEquals(List.of("failed:VALIDATION"), publisher.terminalEvents);
        assertTrue(publisher.errorMessage.contains("No MongoDB connection"));
    }

    @Test
    void boundFileSessionIsUsedWhenStateHasNoConnection()
    {
        fileConnections.onOpen(new FileSession("file-1", URI.create("file:///q.mongo"), "application/vnd.queryeer.mongodb", "mongodb", "local", 1), "");

        RecordingPublisher publisher = execute("{ \"count\": \"orders\" }", Map.of());

        assertEquals(List.of("completed"), publisher.terminalEvents);
    }

    @Test
    void missingDatabaseIsValidation()
    {
        RecordingPublisher publisher = execute("{ \"find\": \"orders\" }", Map.of("connectionId", "nodefault"));

        assertEquals(List.of("failed:VALIDATION"), publisher.terminalEvents);
        assertTrue(publisher.errorMessage.contains("No database selected"));
    }

    @Test
    void disabledConnectionIsValidation()
    {
        RecordingPublisher publisher = execute("{ \"ping\": 1 }", Map.of("connectionId", "disabled"));

        assertEquals(List.of("failed:VALIDATION"), publisher.terminalEvents);
    }

    @Test
    void lockedVaultPropagatesForHostUnlockFlow()
    {
        assertThrows(SecuritySessionClosedException.class, () -> provider.execute("qx-locked", "file-1", "{ \"ping\": 1 }", Map.of("connectionId", "locked"), null, new RecordingPublisher()));
    }

    @Test
    void invokePings()
    {
        @SuppressWarnings("unchecked")
        Map<String, Object> ping = (Map<String, Object>) provider.invoke("file-1", MongoQueryEngineProvider.ACTION_PING, Map.of("engineState", local()));
        assertEquals(true, ping.get("ok"));
        assertEquals(serverVersion(), ping.get("version"));
    }

    @Test
    void crawlerKeepsEnabledConnectionsWithAFingerprintWithoutThePassword() throws Exception
    {
        MongoMetadataCrawler crawler = new MongoMetadataCrawler(clientCache);
        assertEquals(List.of("local", "nodefault", "locked"), crawler.connectionIds(), "disabled connections are left out");
        assertEquals("local", crawler.connectionTitle("local"));
        assertEquals(64, crawler.connectionFingerprint("local")
                .length());
        assertTrue(!crawler.connectionFingerprint("local")
                .equals(crawler.connectionFingerprint("locked")), "another user sees another cluster");
        // The fingerprint never needs the vault; a crawl does, and the host unlocks it
        assertEquals(64, crawler.connectionFingerprint("locked")
                .length());
        assertThrows(SecuritySessionClosedException.class, () -> crawler.crawl("locked", List.of()));
    }

    @Test
    void crawlerListsDatabasesWithTheirCollectionsViewsAndDefinitions() throws Exception
    {
        seedClient.getDatabase("shop")
                .getCollection("orders")
                .createIndex(Document.parse("{ \"status\": 1, \"total\": -1 }"));
        seedClient.getDatabase("shop")
                .createView("openOrders", "orders", List.of(Document.parse("{ \"$match\": { \"status\": \"open\" } }")));
        seedClient.getDatabase("shop")
                .createCollection("metrics", new CreateCollectionOptions().timeSeriesOptions(new TimeSeriesOptions("ts").metaField("sensor")));
        seedClient.getDatabase("shop")
                .createCollection("customers", new CreateCollectionOptions().validationOptions(new ValidationOptions().validator(Document.parse("{ \"$jsonSchema\": { \"required\": [\"email\"] } }"))
                        .validationAction(ValidationAction.WARN)));
        try
        {
            MongoMetadataCrawler crawler = new MongoMetadataCrawler(clientCache);
            List<MetadataNode> databases = crawler.crawl("local", List.of());
            assertTrue(databases.stream()
                    .map(MetadataNode::name)
                    .toList()
                    .containsAll(List.of("shop", "other")));
            MetadataNode shop = child(databases, "shop");
            assertEquals(MongoMetadataCrawler.KIND_DATABASE, shop.kind());
            assertFalse(shop.crawlable(), "its collections come with the root");

            MetadataNode orders = child(shop.children(), "orders");
            assertEquals(MongoMetadataCrawler.KIND_COLLECTION, orders.kind());
            assertTrue(orders.crawlable(), "fields and indexes are a level of their own");
            assertEquals(Map.of("type", "collection"), orders.attributes(), "no document count: it changes all the time");
            MetadataNode view = child(shop.children(), "openOrders");
            assertEquals("view", view.attributes()
                    .get("type"));
            assertEquals("orders", view.attributes()
                    .get("viewOn"));
            assertEquals("[{\"$match\": {\"status\": \"open\"}}]", view.attributes()
                    .get("pipeline"));
            MetadataNode metrics = child(shop.children(), "metrics");
            assertEquals("timeseries", metrics.attributes()
                    .get("type"));
            assertEquals("ts", metrics.attributes()
                    .get("timeField"));
            assertEquals("sensor", metrics.attributes()
                    .get("metaField"));
            MetadataNode customers = child(shop.children(), "customers");
            assertEquals("{\"$jsonSchema\": {\"required\": [\"email\"]}}", customers.attributes()
                    .get("validator"));
            assertEquals("strict", customers.attributes()
                    .get("validationLevel"));
            assertEquals("warn", customers.attributes()
                    .get("validationAction"));

            List<MetadataNode> ordersLevel = crawler.crawl("local", List.of("shop", "orders"));
            assertEquals(List.of(FieldSampler.FIELDS, MongoMetadataCrawler.INDEXES), ordersLevel.stream()
                    .map(MetadataNode::name)
                    .toList());
            List<MetadataNode> indexes = child(ordersLevel, MongoMetadataCrawler.INDEXES).children();
            assertEquals(List.of("_id_", "status_1_total_-1"), indexes.stream()
                    .map(MetadataNode::name)
                    .toList());
            assertEquals(Map.of("key", "{\"status\": 1, \"total\": -1}", "unique", false), indexes.get(1)
                    .attributes());
            assertEquals(List.of(FieldSampler.FIELDS), crawler.crawl("local", List.of("shop", "openOrders"))
                    .stream()
                    .map(MetadataNode::name)
                    .toList(), "a view has no indexes");
            assertThrows(IllegalArgumentException.class, () -> crawler.crawl("local", List.of("shop", "missing")));

            @SuppressWarnings("unchecked")
            Map<String, Long> counts = (Map<String, Long>) provider.invoke("file-1", MongoQueryEngineProvider.ACTION_COLLECTION_COUNTS, Map.of("connectionId", "local", "database", "shop"));
            assertEquals(5L, counts.get("orders"), "counts are read live");
            assertFalse(counts.containsKey("openOrders"), "a view has no count");
            assertThrows(IllegalArgumentException.class, () -> provider.invoke("file-1", MongoQueryEngineProvider.ACTION_COLLECTION_COUNTS, Map.of("connectionId", "local")));
        }
        finally
        {
            seedClient.getDatabase("shop")
                    .getCollection("openOrders")
                    .drop();
            seedClient.getDatabase("shop")
                    .getCollection("metrics")
                    .drop();
            seedClient.getDatabase("shop")
                    .getCollection("customers")
                    .drop();
            seedClient.getDatabase("shop")
                    .getCollection("orders")
                    .dropIndex("status_1_total_-1");
        }
    }

    @Test
    void crawlerSamplesFieldsWithTypesAndPresence() throws Exception
    {
        MetadataNode fields = child(new MongoMetadataCrawler(clientCache).crawl("local", List.of("shop", "orders")), FieldSampler.FIELDS);
        assertEquals(5L, ((Number) fields.attributes()
                .get("sampled")).longValue());
        assertEquals(List.of("_id", "status", "total", "customer", "note", "tags"), fields.children()
                .stream()
                .map(MetadataNode::name)
                .toList(), "_id, then most common, then by name");
        MetadataNode customer = child(fields.children(), "customer");
        assertEquals(List.of("object"), customer.attributes()
                .get("types"));
        assertEquals(40, customer.attributes()
                .get("presence"));
        assertEquals(List.of("name"), customer.children()
                .stream()
                .map(MetadataNode::name)
                .toList(), "embedded fields are the field's children");
        assertEquals(40, customer.children()
                .get(0)
                .attributes()
                .get("presence"));
        MetadataNode status = child(fields.children(), "status");
        assertEquals(Map.of("types", List.of("string"), "presence", 100), status.attributes());
        assertEquals(20, child(fields.children(), "note").attributes()
                .get("presence"));
        MetadataNode tags = child(fields.children(), "tags");
        assertEquals(List.of("array"), tags.attributes()
                .get("types"));
        assertEquals(List.of("string"), tags.attributes()
                .get("elementTypes"), "what a condition on the array compares against");

        assertEquals(List.of("_id", "status", "total", "customer", "customer.name", "note", "tags"), FieldSampler.flatten(fields)
                .stream()
                .map(FieldSampler.Field::path)
                .toList(), "dotted paths for completion, embedded fields after their parent");
    }

    @Test
    void crawlerSamplesFieldsOneLevelDownAndCollapsesDataKeys() throws Exception
    {
        MongoCollection<Document> events = seedClient.getDatabase("shop")
                .getCollection("kafka_events");
        Document byUser = new Document();
        for (int i = 0; i <= FieldSampler.MAX_CHILDREN; i++)
        {
            byUser.append("u_" + i, i % 2 == 0 ? i
                    : "x");
        }
        events.insertMany(List.of(Document.parse("{ \"payload\": { \"orderId\": 1, \"status\": \"new\", \"meta\": { \"deep\": 1 }, \"a.b\": 1, \"$odd\": 1 } }"),
                Document.parse("{ \"payload\": { \"orderId\": 2, \"lines\": [] } }"), Document.parse("{ \"payload\": \"not a document\" }"), Document.parse("{ \"items\": [ { \"sku\": \"x\" } ] }"),
                new Document("scores", byUser)));
        try
        {
            MetadataNode fields = child(new MongoMetadataCrawler(clientCache).crawl("local", List.of("shop", "kafka_events")), FieldSampler.FIELDS);

            MetadataNode payload = child(fields.children(), "payload");
            assertEquals(List.of("object", "string"), payload.attributes()
                    .get("types"));
            assertEquals(List.of("orderId", "lines", "meta", "status"), payload.children()
                    .stream()
                    .map(MetadataNode::name)
                    .toList(), "one level down only, no keys dot notation cannot address");
            MetadataNode orderId = payload.children()
                    .get(0);
            assertEquals(List.of("int"), orderId.attributes()
                    .get("types"));
            assertEquals(40, orderId.attributes()
                    .get("presence"));
            assertFalse(payload.children()
                    .get(1)
                    .attributes()
                    .containsKey("elementTypes"), "payload.lines was only sampled empty");
            assertEquals(List.of("object"), child(fields.children(), "items").attributes()
                    .get("elementTypes"), "items holds documents");

            // Keyed by user id: the keys are data, so only their number and value types are kept
            MetadataNode scores = child(fields.children(), "scores");
            assertEquals(1, scores.children()
                    .size());
            MetadataNode dynamic = scores.children()
                    .get(0);
            assertEquals(FieldSampler.KIND_DYNAMIC_KEYS, dynamic.kind());
            assertEquals(Map.of("keyCount", FieldSampler.MAX_CHILDREN + 1, "types", List.of("int", "string")), dynamic.attributes());
            assertFalse(FieldSampler.flatten(fields)
                    .stream()
                    .anyMatch(field -> field.path()
                            .startsWith("scores.")),
                    "no column per key in completion");
        }
        finally
        {
            events.drop();
        }
    }

    @Test
    void crawlerListsTheMostCommonTopLevelKeysAndCountsTheRest() throws Exception
    {
        MongoCollection<Document> daily = seedClient.getDatabase("shop")
                .getCollection("daily_totals");
        // Each document keyed by date, plus a real field in all of them
        List<Document> documents = new ArrayList<>();
        for (int d = 0; d < 3; d++)
        {
            Document document = new Document("store", "s" + d);
            for (int i = 0; i < FieldSampler.MAX_CHILDREN; i++)
            {
                document.append("2026-" + d + "-" + i, i);
            }
            documents.add(document);
        }
        daily.insertMany(documents);
        try
        {
            MetadataNode fields = child(new MongoMetadataCrawler(clientCache).crawl("local", List.of("shop", "daily_totals")), FieldSampler.FIELDS);
            List<MetadataNode> children = fields.children();
            assertEquals(FieldSampler.MAX_CHILDREN + 1, children.size(), "the most common keys, then one node for the rest");
            assertEquals(List.of("_id", "store"), children.subList(0, 2)
                    .stream()
                    .map(MetadataNode::name)
                    .toList(), "the fields in every document come first");
            MetadataNode rest = children.get(children.size() - 1);
            assertEquals(FieldSampler.KIND_DYNAMIC_KEYS, rest.kind());
            assertEquals(Map.of("keyCount", 3 * FieldSampler.MAX_CHILDREN + 2 - FieldSampler.MAX_CHILDREN, "types", List.of("int")), rest.attributes());
            assertEquals(FieldSampler.MAX_CHILDREN, FieldSampler.flatten(fields)
                    .size(), "completion gets no column for the counted keys");
        }
        finally
        {
            daily.drop();
        }
    }

    @Test
    void overviewSamplesTheServersTotalsWithItsClock()
    {
        Map<String, Object> info = MongoOverview.info(seedClient);
        assertEquals(false, info.get("replicaSet"), "a standalone server");
        assertEquals(false, info.get("mongos"));
        assertEquals(true, info.get("wiredTiger"));

        long before = System.currentTimeMillis();
        Map<String, Object> sample = MongoOverview.sample(seedClient);
        long time = ((Number) sample.get("time")).longValue();
        assertTrue(Math.abs(time - before) < 60_000, "the server's clock: " + time);

        @SuppressWarnings("unchecked")
        Map<String, Object> values = (Map<String, Object>) sample.get("values");
        assertTrue(values.get("ops.query") instanceof Double);
        assertTrue((Double) values.get("connections.current") >= 1d);
        assertTrue((Double) values.get("cache.max") > 0d);
        assertEquals(List.of("numerator", "denominator"), List.copyOf(((Map<?, ?>) values.get("latency.reads")).keySet()));
        assertFalse(values.containsKey("repl.lag"), "no lag outside a replica set");

        @SuppressWarnings("unchecked")
        Map<String, Object> slowest = (Map<String, Object>) ((Map<String, Object>) sample.get("tables")).get(MongoOverview.TABLE_SLOWEST);
        assertEquals(List.of("op", "ns", "seconds", "plan", "client"), slowest.get("columns"));
    }

    @Test
    void crawlerKeepsTheLevelWhenTheSampleFails() throws Exception
    {
        // Fails on every document it reads
        seedClient.getDatabase("shop")
                .createView("broken", "orders", List.of(Document.parse("{ \"$project\": { \"x\": { \"$divide\": [ 1, 0 ] } } }")));
        try
        {
            MetadataNode fields = child(new MongoMetadataCrawler(clientCache).crawl("local", List.of("shop", "broken")), FieldSampler.FIELDS);
            assertEquals(List.of(), fields.children());
            assertTrue(fields.attributes()
                    .get("error") instanceof String, "why, for the explorer: " + fields.attributes());
        }
        finally
        {
            seedClient.getDatabase("shop")
                    .getCollection("broken")
                    .drop();
        }
    }

    @Test
    void queriesTellTheMetadataCacheWhichCollectionsTheyUse()
    {
        List<List<Object>> usage = new ArrayList<>();
        MetadataCache metadata = (MetadataCache) Proxy.newProxyInstance(getClass().getClassLoader(), new Class<?>[] { MetadataCache.class }, (_, method, args) ->
        {
            if ("recordUsage".equals(method.getName()))
            {
                usage.add(List.of(args[0], args[1]));
                return null;
            }
            throw new UnsupportedOperationException(method.getName());
        });
        provider = new MongoQueryEngineProvider(clientCache, fileConnections, LargeValueStore.inlineOnly(), metadata, logger);

        RecordingPublisher publisher = execute(
                "{ \"find\": \"orders\" }\n{ \"count\": \"things\", \"$db\": \"other\" }\n{ \"explain\": { \"find\": \"orders\" } }\n{ \"dbStats\": 1 }\n{ \"find\": \"ordrs\" }", local());

        assertEquals(List.of("completed"), publisher.terminalEvents);
        assertEquals(
                List.of(List.of("local", List.of("shop", "orders")), List.of("local", List.of("other", "things")), List.of("local", List.of("shop", "orders")),
                        List.of("local", List.of("shop", "ordrs"))),
                usage, "the collection each command names, also inside an explain, and none for a database-wide command; core ignores a name that isn't a collection");
    }

    private static MetadataNode child(List<MetadataNode> nodes, String name)
    {
        return nodes.stream()
                .filter(node -> node.name()
                        .equals(name))
                .findFirst()
                .orElseThrow(() -> new AssertionError("No " + name
                                                      + " in "
                                                      + nodes.stream()
                                                              .map(MetadataNode::name)
                                                              .toList()));
    }

    @Test
    @SuppressWarnings("unchecked")
    void invokeListsDistinctValuesForSuggestions()
    {
        Map<String, Object> status = (Map<String, Object>) provider.invoke("file-1", MongoQueryEngineProvider.ACTION_VALUES,
                Map.of("connectionId", "local", "database", "shop", "collection", "orders", "field", "status"));
        assertEquals(true, status.get("complete"));
        assertEquals(List.of(Map.of("type", "string", "text", "closed"), Map.of("type", "string", "text", "open")), status.get("values"));
        assertNull(status.get("sampled"), "small collections are read in full");

        Map<String, Object> sampled = MongoQueryEngineProvider.distinctValues(seedClient, "shop", "orders", "status", 2);
        assertEquals(MongoQueryEngineProvider.VALUE_SUGGESTION_SAMPLE_SIZE, sampled.get("sampled"), "larger collections are sampled");
        assertEquals(status.get("values"), sampled.get("values"));

        Map<String, Object> totals = (Map<String, Object>) provider.invoke("file-1", MongoQueryEngineProvider.ACTION_VALUES,
                Map.of("connectionId", "local", "database", "shop", "collection", "orders", "field", "total"));
        assertEquals(List.of("10", "20", "30", "40", "50"), ((List<Map<String, Object>>) totals.get("values")).stream()
                .map(v -> v.get("text"))
                .toList(), "numbers in numeric order");

        Map<String, Object> tags = (Map<String, Object>) provider.invoke("file-1", MongoQueryEngineProvider.ACTION_VALUES,
                Map.of("connectionId", "local", "database", "shop", "collection", "orders", "field", "tags"));
        assertEquals(List.of(Map.of("type", "string", "text", "x")), tags.get("values"), "array elements one by one");

        Map<String, Object> nested = (Map<String, Object>) provider.invoke("file-1", MongoQueryEngineProvider.ACTION_VALUES,
                Map.of("connectionId", "local", "database", "shop", "collection", "orders", "field", "customer.name"));
        assertEquals(List.of(Map.of("type", "string", "text", "A"), Map.of("type", "string", "text", "B")), nested.get("values"));

        Map<String, Object> documents = (Map<String, Object>) provider.invoke("file-1", MongoQueryEngineProvider.ACTION_VALUES,
                Map.of("connectionId", "local", "database", "shop", "collection", "orders", "field", "customer"));
        assertEquals(List.of(), documents.get("values"), "embedded documents cannot be typed into a filter");

        MongoCollection<Document> many = seedClient.getDatabase("shop")
                .getCollection("many_values");
        List<Document> documentsWithManyValues = new java.util.ArrayList<>();
        for (int i = 0; i <= MongoQueryEngineProvider.VALUE_SUGGESTION_LIMIT; i++)
        {
            documentsWithManyValues.add(new Document("n", i));
        }
        many.insertMany(documentsWithManyValues);
        try
        {
            Map<String, Object> tooMany = (Map<String, Object>) provider.invoke("file-1", MongoQueryEngineProvider.ACTION_VALUES,
                    Map.of("connectionId", "local", "database", "shop", "collection", "many_values", "field", "n"));
            assertEquals(false, tooMany.get("complete"));
            assertEquals(List.of(), tooMany.get("values"));
        }
        finally
        {
            many.drop();
        }
        assertThrows(IllegalArgumentException.class,
                () -> provider.invoke("file-1", MongoQueryEngineProvider.ACTION_VALUES, Map.of("connectionId", "local", "database", "shop", "collection", "orders", "field", "$where")));
    }

    @Test
    @SuppressWarnings("unchecked")
    void invokeReturnsWholeDocumentsByIdInOrder()
    {
        List<String> documents = (List<String>) provider.invoke("file-1", MongoQueryEngineProvider.ACTION_DOCUMENTS,
                Map.of("connectionId", "local", "database", "shop", "collection", "orders", "ids", "[3, { \"$numberLong\": \"1\" }, 99]"));

        assertEquals(2, documents.size(), "an id that matches nothing is left out");
        assertEquals(3, Document.parse(documents.get(0))
                .getInteger("_id"), "in the order asked for");
        assertEquals("late", Document.parse(documents.get(0))
                .getString("note"));
        assertEquals(1, Document.parse(documents.get(1))
                .getInteger("_id"), "a long id finds an int _id, as the query does");
        assertTrue(documents.get(1)
                .lines()
                .count() > 1, "indented for reading");
    }

    @Test
    void testConnectionReportsVersionOrReason()
    {
        @SuppressWarnings("unchecked")
        Map<String, Object> ok = (Map<String, Object>) provider.invoke(null, MongoQueryEngineProvider.ACTION_TEST_CONNECTION, Map.of("connection", Map.of("connectionId", "unsaved", "hosts", hosts)));
        assertEquals(true, ok.get("ok"), String.valueOf(ok));
        assertEquals(serverVersion(), ok.get("version"));

        @SuppressWarnings("unchecked")
        Map<String, Object> noHosts = (Map<String, Object>) provider.invoke(null, MongoQueryEngineProvider.ACTION_TEST_CONNECTION, Map.of("connection", Map.of("connectionId", "unsaved")));
        assertEquals(false, noHosts.get("ok"));

        @SuppressWarnings("unchecked")
        Map<String, Object> badOptions = (Map<String, Object>) provider.invoke(null, MongoQueryEngineProvider.ACTION_TEST_CONNECTION,
                Map.of("connection", Map.of("connectionId", "unsaved", "hosts", hosts, "options", "notAnOption=%%")));
        assertEquals(false, badOptions.get("ok"));
        assertTrue(badOptions.get("message") != null);

        assertThrows(SecuritySessionClosedException.class, () -> provider.invoke(null, MongoQueryEngineProvider.ACTION_TEST_CONNECTION,
                Map.of("connection", Map.of("connectionId", "unsaved", "hosts", hosts, "username", "u", "password", Map.of("secretRef", "locked")))));
    }

    @Test
    void clientIsReusedUntilSettingsChange()
    {
        MongoClient first = clientCache.get("local")
                .client();
        MongoClient second = clientCache.get("local")
                .client();

        assertTrue(first == second);
    }

    private RecordingPublisher execute(String text, Map<String, Object> engineState)
    {
        RecordingPublisher publisher = new RecordingPublisher();
        provider.execute("qx-" + System.nanoTime(), "file-1", text, engineState, null, publisher);
        return publisher;
    }

    private RecordingPublisher plan(String text, String intent)
    {
        RecordingPublisher publisher = new RecordingPublisher();
        provider.execute("qx-" + System.nanoTime(), "file-1", text, local(), new QueryExecuteOptions(null, null, intent, null, null), publisher);
        return publisher;
    }

    private static com.queryeer.backend.contract.graph.GraphVertex vertex(com.queryeer.backend.contract.graph.GraphDocument graph, String label)
    {
        return graph.vertices()
                .stream()
                .filter(v -> label.equals(v.label()))
                .findFirst()
                .orElseThrow(() -> new AssertionError(label + " not in "
                                                      + graph.vertices()
                                                              .stream()
                                                              .map(com.queryeer.backend.contract.graph.GraphVertex::label)
                                                              .toList()));
    }

    private static Object property(com.queryeer.backend.contract.graph.GraphVertex vertex, String id)
    {
        return vertex.properties()
                .stream()
                .flatMap(group -> group.properties()
                        .stream())
                .filter(p -> id.equals(p.id()))
                .map(com.queryeer.backend.contract.graph.GraphProperty::value)
                .findFirst()
                .orElse(null);
    }

    @Test
    void estimatedPlanShowsTheWinningPlanWithoutRunningTheQuery()
    {
        RecordingPublisher publisher = plan("""
                db.orders.find({ status: 'open' }).sort({ total: -1 })
                { "listIndexes": "orders" }
                db.orders.find({ _id: 2 })
                """, "plan.estimated");

        assertEquals(List.of("completed"), publisher.terminalEvents, String.valueOf(publisher.errorMessage));
        assertEquals(List.of("rows", "plan"), publisher.features);
        assertEquals(2, publisher.artifacts.size(), "one plan per explainable statement");
        assertEquals(2, publisher.resultSets.size(), "each explain reply as a row, as JSON to read or copy");
        assertTrue(publisher.resultSets.get(0)
                .columns()
                .contains("queryPlanner"));
        assertFalse(publisher.resultSets.get(0)
                .columns()
                .contains("executionStats"), "the query is not run");
        assertFalse(publisher.resultSets.get(0)
                .columns()
                .contains("ok"));
        assertEquals("Estimated plan: find orders", publisher.artifacts.get(0)
                .title());
        assertEquals("plan", publisher.artifacts.get(0)
                .capability());

        var graph = publisher.artifacts.get(0)
                .graph();
        var scan = vertex(graph, "COLLSCAN");
        assertEquals("collscan", scan.overlays()
                .get(0)
                .id(), "a collection scan is flagged");
        assertEquals("#7f1d1d", scan.style()
                .backgroundColor());
        var sort = vertex(graph, "SORT");
        assertEquals(1, graph.edges()
                .stream()
                .filter(e -> e.sourceVertexId()
                        .equals(scan.id())
                        && e.targetVertexId()
                                .equals(sort.id()))
                .count(), "data flows from the scan to the sort");
        assertTrue(graph.description()
                .startsWith("Estimated: the query was not run"), graph.description());

        assertTrue(publisher.messages.stream()
                .anyMatch(m -> m.message()
                        .equals("Line 2: listIndexes has no query plan. Plans are shown for find, aggregate, count and distinct.")),
                publisher.messages.toString());
    }

    @Test
    void actualPlanAddsWhatEachStageDid()
    {
        RecordingPublisher publisher = plan("""
                db.orders.find({ status: 'open' })
                db.orders.aggregate([{ $match: { total: { $gte: 20 } } }, { $group: { _id: '$status', n: { $sum: 1 } } }, { $sort: { n: -1 } }])
                db.orders.countDocuments({ status: 'closed' })
                """, "plan.actual");

        assertEquals(List.of("completed"), publisher.terminalEvents, String.valueOf(publisher.errorMessage));
        assertEquals(3, publisher.artifacts.size());
        assertTrue(publisher.resultSets.get(0)
                .columns()
                .contains("executionStats"));
        var find = publisher.artifacts.get(0)
                .graph();
        assertEquals("Actual plan: find orders", publisher.artifacts.get(0)
                .title());
        var scan = vertex(find, "COLLSCAN");
        assertEquals(3L, property(scan, "returned"));
        assertEquals(5L, property(scan, "docsExamined"));
        assertTrue(find.description()
                .startsWith("Returned 3 · examined 5 documents and 0 index keys"), find.description());

        var aggregate = publisher.artifacts.get(1)
                .graph();
        assertTrue(aggregate.vertices()
                .stream()
                .anyMatch(v -> v.label()
                        .equals("COLLSCAN")),
                "the aggregation's scan: " + aggregate.vertices());
        assertTrue(aggregate.vertices()
                .stream()
                .anyMatch(v -> v.label()
                        .equals("GROUP")
                        || v.label()
                                .equals("$group")),
                "the $group, pushed down or not: " + aggregate.vertices());
        assertTrue(aggregate.description()
                .contains("examined 5 documents"), aggregate.description());

        assertEquals("Actual plan: count orders", publisher.artifacts.get(2)
                .title());
    }

    @Test
    void anExplainWrittenByHandShowsRowsAndAPlan()
    {
        RecordingPublisher publisher = execute("db.orders.find({ status: 'open' }).explain('executionStats')", local());

        assertEquals(List.of("completed"), publisher.terminalEvents, String.valueOf(publisher.errorMessage));
        assertEquals(List.of("rows", "plan"), publisher.features);
        assertEquals(1, publisher.resultSets.size(), "the explain reply as a row, as before");
        assertEquals("Query plan: find orders", publisher.artifacts.get(0)
                .title());
        assertEquals(5L, property(vertex(publisher.artifacts.get(0)
                .graph(), "COLLSCAN"), "docsExamined"));
    }

    /** The server version of the image under test: its tag. */
    private String serverVersion()
    {
        return image.substring(image.indexOf(':') + 1);
    }

    private static Map<String, Object> local()
    {
        return Map.of("connectionId", "local");
    }

    private void waitForServerOperation(String comment) throws InterruptedException
    {
        long until = System.nanoTime() + TimeUnit.SECONDS.toNanos(10);
        while (System.nanoTime() < until)
        {
            if (serverOperationRunning(comment))
            {
                return;
            }
            Thread.sleep(50);
        }
        throw new AssertionError("server operation " + comment + " never started");
    }

    private boolean serverOperationRunning(String comment)
    {
        List<Document> pipeline = List.of(Document.parse("{ \"$currentOp\": {} }"), new Document("$match", new Document("command.comment", comment)));
        return seedClient.getDatabase("admin")
                .aggregate(pipeline)
                .first() != null;
    }

    private static final class FakeConfig implements ConfigService
    {
        private final SettingsModule module;

        FakeConfig(SettingsModule module)
        {
            this.module = module;
        }

        @Override
        public String get(String key)
        {
            return null;
        }

        @Override
        public SettingsModule getModule(String moduleId)
        {
            return MongoConnectionSettings.MODULE_ID.equals(moduleId) ? module
                    : null;
        }

        @Override
        public Object materializeSecrets(Object payload)
        {
            if (payload instanceof Map<?, ?> map
                    && "locked".equals(map.get("secretRef")))
            {
                throw new SecuritySessionClosedException("Vault is locked");
            }
            return payload;
        }
    }
}
