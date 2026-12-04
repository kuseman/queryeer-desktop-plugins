package com.queryeer.plugin.mongodb;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HexFormat;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.TimeUnit;

import org.bson.BsonArray;
import org.bson.BsonBoolean;
import org.bson.BsonDocument;
import org.bson.BsonString;

import com.mongodb.MongoCommandException;
import com.mongodb.MongoException;
import com.mongodb.MongoInterruptedException;
import com.mongodb.client.MongoClient;
import com.mongodb.client.MongoDatabase;
import com.queryeer.backend.api.metadata.MetadataCache;
import com.queryeer.backend.api.metadata.MetadataCrawler;
import com.queryeer.backend.api.metadata.MetadataNode;

/**
 * The MongoDB metadata the cache keeps fresh, per enabled connection:
 * <ul>
 * <li>the root: databases (kind {@value #KIND_DATABASE}), each with its collections, views and time-series collections (kind {@value #KIND_COLLECTION}, with {@code type} and its definition:
 * what a view is on, how a time-series collection is keyed, the validator). Collections are crawlable;</li>
 * <li>level {@code [database, collection]}: the sampled fields ({@link FieldSampler}), and the indexes (kind {@value #KIND_INDEX}, under a node named {@value #INDEXES}) except for a view.</li>
 * </ul>
 * Document counts are left out: they change all the time, so the explorer reads them live.
 */
final class MongoMetadataCrawler implements MetadataCrawler
{
    /** Raise when the nodes' shape changes: a cache of another version is emptied and crawled again. */
    static final int FORMAT_VERSION = 1;
    static final String KIND_DATABASE = "database";
    static final String KIND_COLLECTION = "collection";
    static final String INDEXES = "indexes";
    static final String KIND_INDEXES = "indexes";
    static final String KIND_INDEX = "index";
    /** Each server call of a crawl gives up after this long, well within the cache's 60 s per crawl. */
    static final long OPERATION_TIMEOUT_MS = 30_000;
    /** MongoDB's "Unauthorized" error code. */
    private static final int UNAUTHORIZED = 13;

    private final MongoClientCache clients;

    MongoMetadataCrawler(MongoClientCache clients)
    {
        this.clients = clients;
    }

    @Override
    public int formatVersion()
    {
        return FORMAT_VERSION;
    }

    @Override
    public List<String> connectionIds()
    {
        return clients.allSettings()
                .stream()
                .filter(MongoConnectionSettings::enabled)
                .map(MongoConnectionSettings::connectionId)
                .toList();
    }

    @Override
    public String connectionTitle(String connectionId)
    {
        return settings(connectionId).displayName();
    }

    /** What the cluster and what the user sees depend on: the hosts and options, the user and their auth database, TLS. Not the password, which the vault holds. */
    @Override
    public String connectionFingerprint(String connectionId)
    {
        MongoConnectionSettings settings = settings(connectionId);
        String raw = String.join("\u0000", settings.connectionString(), String.valueOf(settings.username()), settings.effectiveAuthDatabase(), String.valueOf(settings.tls()));
        try
        {
            return HexFormat.of()
                    .formatHex(MessageDigest.getInstance("SHA-256")
                            .digest(raw.getBytes(StandardCharsets.UTF_8)));
        }
        catch (NoSuchAlgorithmException e)
        {
            throw new IllegalStateException(e);
        }
    }

    @Override
    public List<MetadataNode> crawl(String connectionId, List<String> path) throws Exception
    {
        MongoClient client = clients.get(connectionId)
                .client();
        if (path.isEmpty())
        {
            return databases(client);
        }
        if (path.size() == 2)
        {
            return collection(client.getDatabase(path.get(0))
                    .withTimeout(OPERATION_TIMEOUT_MS, TimeUnit.MILLISECONDS), path.get(1));
        }
        throw new IllegalArgumentException("Not a MongoDB metadata level: " + path);
    }

    private static List<MetadataNode> databases(MongoClient client)
    {
        List<String> names = client.withTimeout(OPERATION_TIMEOUT_MS, TimeUnit.MILLISECONDS)
                .listDatabaseNames()
                .into(new ArrayList<>());
        names.sort(Comparator.comparing(name -> name.toLowerCase(Locale.ROOT)));
        List<MetadataNode> result = new ArrayList<>();
        for (String name : names)
        {
            if (Thread.currentThread()
                    .isInterrupted())
            {
                throw new IllegalStateException("Interrupted");
            }
            MongoDatabase database = client.getDatabase(name)
                    .withTimeout(OPERATION_TIMEOUT_MS, TimeUnit.MILLISECONDS);
            Map<String, Object> attributes = new LinkedHashMap<>();
            List<MetadataNode> collections;
            try
            {
                collections = collections(database);
            }
            catch (MongoCommandException e)
            {
                // Listed, but its collections can't be: show the database with why, and the other databases, not a failed crawl
                collections = List.of();
                if (e.getErrorCode() == UNAUTHORIZED)
                {
                    attributes.put("unauthorized", true);
                }
                else
                {
                    attributes.put("error", e.getErrorMessage());
                }
            }
            result.add(new MetadataNode(name, KIND_DATABASE, attributes, collections, false));
        }
        return result;
    }

    /** A database's collections and views, sorted by name, with what the explorer shows about each. */
    static List<MetadataNode> collections(MongoDatabase database)
    {
        List<MetadataNode> result = new ArrayList<>();
        for (BsonDocument info : database.listCollections(BsonDocument.class))
        {
            String name = info.getString("name")
                    .getValue();
            String type = info.getString("type", new BsonString("collection"))
                    .getValue();
            Map<String, Object> attributes = new LinkedHashMap<>();
            attributes.put("type", type);

            // Details for tooltips: what a view is defined on, and how a time-series collection is keyed
            BsonDocument options = info.getDocument("options", new BsonDocument());
            if ("view".equals(type))
            {
                attributes.put("viewOn", options.getString("viewOn", new BsonString(""))
                        .getValue());
                attributes.put("pipeline", ValueMapper.json(options.getArray("pipeline", new BsonArray())));
            }
            BsonDocument timeseries = options.getDocument("timeseries", null);
            if (timeseries != null)
            {
                attributes.put("timeField", timeseries.getString("timeField", new BsonString(""))
                        .getValue());
                if (timeseries.containsKey("metaField"))
                {
                    attributes.put("metaField", timeseries.getString("metaField")
                            .getValue());
                }
                if (timeseries.containsKey("granularity"))
                {
                    attributes.put("granularity", timeseries.getString("granularity")
                            .getValue());
                }
            }
            // Document validation rules ($jsonSchema or query operators), with how strictly they are enforced
            BsonDocument validator = options.getDocument("validator", null);
            if (validator != null
                    && !validator.isEmpty())
            {
                attributes.put("validator", ValueMapper.json(validator));
                attributes.put("validationLevel", options.getString("validationLevel", new BsonString("strict"))
                        .getValue());
                attributes.put("validationAction", options.getString("validationAction", new BsonString("error"))
                        .getValue());
            }
            result.add(new MetadataNode(name, KIND_COLLECTION, attributes, List.of(), true));
        }
        result.sort(Comparator.comparing(node -> node.name()
                .toLowerCase(Locale.ROOT)));
        return result;
    }

    /** A collection's sampled fields, and its indexes unless it is a view (which has none: listIndexes fails on it). */
    private static List<MetadataNode> collection(MongoDatabase database, String collection)
    {
        BsonDocument info = database.listCollections(BsonDocument.class)
                .filter(new BsonDocument("name", new BsonString(collection)))
                .first();
        if (info == null)
        {
            throw new IllegalArgumentException("Collection " + database.getName() + "." + collection + " does not exist");
        }
        List<MetadataNode> result = new ArrayList<>();
        try
        {
            // With a client-side timeout set, the driver ignores maxTime: the sample gets its own, shorter one
            result.add(FieldSampler.sample(database.withTimeout(FieldSampler.MAX_TIME_MS, TimeUnit.MILLISECONDS), collection, FieldSampler.SAMPLE_SIZE, FieldSampler.MAX_TIME_MS));
        }
        catch (MongoInterruptedException e)
        {
            throw e;
        }
        catch (MongoException e)
        {
            // Too slow to sample, no find privilege, a view whose pipeline fails: the indexes are still worth keeping
            result.add(FieldSampler.failed(e.getMessage()));
        }
        if (!"view".equals(info.getString("type", new BsonString("collection"))
                .getValue()))
        {
            result.add(new MetadataNode(INDEXES, KIND_INDEXES, Map.of(), indexes(database, collection), false));
        }
        return result;
    }

    /** {@code key} as relaxed Extended JSON, {@code unique}. */
    private static List<MetadataNode> indexes(MongoDatabase database, String collection)
    {
        List<MetadataNode> result = new ArrayList<>();
        for (BsonDocument index : database.getCollection(collection)
                .listIndexes(BsonDocument.class))
        {
            Map<String, Object> attributes = new LinkedHashMap<>();
            attributes.put("key", ValueMapper.json(index.getDocument("key", new BsonDocument())));
            attributes.put("unique", index.getBoolean("unique", BsonBoolean.FALSE)
                    .getValue());
            result.add(MetadataNode.leaf(index.getString("name", new BsonString(""))
                    .getValue(), KIND_INDEX, attributes));
        }
        return result;
    }

    /**
     * Records that a query or completion used {@code database.collection}, so the cache keeps its fields fresh. Only when the stored root lists it as a collection of the database: usage is stored,
     * and a name that isn't one (a typo, a user name in {@code usersInfo}) would be crawled and fail for days.
     */
    static void recordUsage(MetadataCache metadata, String connectionId, String database, String collection)
    {
        boolean known = metadata.snapshot(connectionId, List.of(), 2)
                .flatMap(root -> root.nodes()
                        .stream()
                        .filter(node -> node.name()
                                .equals(database))
                        .findFirst())
                .map(node -> node.children()
                        .stream()
                        .anyMatch(child -> child.name()
                                .equals(collection)))
                .orElse(false);
        if (known)
        {
            metadata.recordUsage(connectionId, List.of(database, collection));
        }
    }

    private MongoConnectionSettings settings(String connectionId)
    {
        return clients.allSettings()
                .stream()
                .filter(settings -> settings.connectionId()
                        .equals(connectionId))
                .findFirst()
                .orElseThrow(() -> new IllegalArgumentException("No MongoDB connection " + connectionId));
    }
}
