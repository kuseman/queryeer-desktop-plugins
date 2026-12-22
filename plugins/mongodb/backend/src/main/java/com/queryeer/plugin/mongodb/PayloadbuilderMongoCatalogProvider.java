package com.queryeer.plugin.mongodb;

import static com.queryeer.backend.api.PayloadUtils.stringValue;

import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

import com.mongodb.client.MongoClient;
import com.queryeer.backend.api.metadata.MetadataCache;
import com.queryeer.backend.api.metadata.MetadataNode;
import com.queryeer.backend.queryengine.payloadbuilder.PayloadbuilderCatalogProviderContributor;
import com.queryeer.backend.queryengine.payloadbuilder.PayloadbuilderCatalogSqlEditorServices;
import com.queryeer.backend.queryengine.payloadbuilder.PayloadbuilderCatalogSqlEditorServices.TableColumn;
import com.queryeer.backend.queryengine.payloadbuilder.PayloadbuilderCatalogSqlEditorServices.TableColumns;
import com.queryeer.backend.queryengine.payloadbuilder.PayloadbuilderCatalogSqlEditorServices.TableColumnsRequest;

import se.kuseman.payloadbuilder.api.catalog.Catalog;
import se.kuseman.payloadbuilder.api.execution.IQuerySession;
import se.kuseman.payloadbuilder.api.execution.ValueVector;
import se.kuseman.payloadbuilder.catalog.mongodb.MongoCatalog;

/**
 * The {@code mongodb} payloadbuilder catalog over this plugin's connections. A file's catalog instance stores {@code { connectionId }}; before each run the connection is looked up in this
 * plugin's settings and handed to payloadbuilder's {@link MongoCatalog} as a connection string with credentials.
 *
 * <p>
 * Payloadbuilder's catalog builds its own client from these properties; a TLS connection that allows invalid certificates also sets {@link MongoCatalog#TLS_ALLOW_INVALID_CERTIFICATES_KEY}
 * (payloadbuilder 1.16). Table and column completion, hover and symbols come from the catalog's system tables, as for Queryeer's built-in catalogs. Payloadbuilder's {@code sys#columns} lists only
 * {@code _id} and single-field indexed fields, so the sampled fields of a collection the query references are added from the plugin's metadata cache
 * ({@link PayloadbuilderCatalogSqlEditorServices#systemTables(TableColumns)}, Queryeer 0.23).
 * </p>
 */
final class PayloadbuilderMongoCatalogProvider implements PayloadbuilderCatalogProviderContributor
{
    static final String CATALOG_ID = "mongodb";
    static final String KEY_CONNECTION_ID = "connectionId";
    /** Completion waits for the sample, so it is smaller and stops sooner than the explorer's. */
    static final int COMPLETION_SAMPLE_SIZE = 100;
    static final long COMPLETION_SAMPLE_MAX_TIME_MS = 2_000;

    private final MongoClientCache clients;
    /** The plugin's metadata cache; null in tests without one. */
    private final MetadataCache metadata;
    private final MongoCatalog catalog = new MongoCatalog();
    /** One instance: its cache of sampled fields lives in it. */
    private final PayloadbuilderCatalogSqlEditorServices editorServices = PayloadbuilderCatalogSqlEditorServices.systemTables(this::sampledColumns);

    PayloadbuilderMongoCatalogProvider(MongoClientCache clients, MetadataCache metadata)
    {
        this.clients = clients;
        this.metadata = metadata;
    }

    @Override
    public String catalogId()
    {
        return CATALOG_ID;
    }

    @Override
    public Catalog createCatalog()
    {
        return catalog;
    }

    @Override
    public PayloadbuilderCatalogSqlEditorServices editorServices()
    {
        return editorServices;
    }

    /**
     * The fields of {@code database.collection}: top-level fields and those one level down ({@code payload.orderId}), with their types and how often they occurred. From the metadata cache when it
     * has them. Else from a quick sample of {@value #COMPLETION_SAMPLE_SIZE} documents, and the cache is told the collection is in use, so it samples it fully in the background. None without a
     * connection, or when the sample fails or runs out of time.
     */
    List<TableColumn> sampledColumns(TableColumnsRequest request)
    {
        String connectionId = stringValue(request.properties(), KEY_CONNECTION_ID);
        // A database name never contains '.', a collection name may
        int dot = request.table()
                .indexOf('.');
        if (connectionId == null
                || connectionId.isBlank()
                || dot <= 0
                || dot == request.table()
                        .length() - 1)
        {
            return List.of();
        }
        String database = request.table()
                .substring(0, dot);
        String collection = request.table()
                .substring(dot + 1);
        MetadataNode fields = cachedFields(connectionId, database, collection);
        if (fields == null)
        {
            MongoClient client = clients.get(connectionId)
                    .client();
            fields = FieldSampler.sample(client.getDatabase(database), collection, COMPLETION_SAMPLE_SIZE, COMPLETION_SAMPLE_MAX_TIME_MS);
            if (metadata != null)
            {
                MongoMetadataCrawler.recordUsage(metadata, connectionId, database, collection);
            }
        }
        return FieldSampler.flatten(fields)
                .stream()
                .map(field -> new TableColumn(field.path(), field.types()
                        .isEmpty() ? null
                                : String.join(" | ", field.types()),
                        field.describe()))
                .toList();
    }

    /** The collection's fields node from the metadata cache, or null when it hasn't sampled them yet. */
    private MetadataNode cachedFields(String connectionId, String database, String collection)
    {
        if (metadata == null)
        {
            return null;
        }
        return metadata.snapshot(connectionId, List.of(database, collection), 3)
                .flatMap(snapshot -> snapshot.nodes()
                        .stream()
                        .filter(node -> FieldSampler.KIND_FIELDS.equals(node.kind())
                                // A failed sample: try the quick one
                                && !node.attributes()
                                        .containsKey("error"))
                        .findFirst())
                .orElse(null);
    }

    @Override
    public void injectProperties(IQuerySession session, String alias, Map<String, Object> properties)
    {
        clearCatalogProperties(session, alias);
        String connectionId = stringValue(properties, KEY_CONNECTION_ID);
        if (connectionId == null
                || connectionId.isBlank())
        {
            return;
        }
        MongoConnectionSettings connection;
        String password;
        try
        {
            connection = clients.findSettings(connectionId);
            password = clients.resolvePassword(connection);
        }
        catch (QueryValidationException e)
        {
            // Not found, disabled, or no password: a problem with the file's catalog setup, not an internal error
            throw new IllegalArgumentException("Catalog '" + alias + "': " + e.getMessage(), e);
        }
        session.setCatalogProperty(alias, MongoCatalog.CONNECTIONSTRING_KEY, catalogConnectionString(connection));
        if (connection.tls()
                && connection.tlsAllowInvalidCertificates())
        {
            // As the plugin's own client: trust any certificate and host name, only on a TLS connection
            session.setCatalogProperty(alias, MongoCatalog.TLS_ALLOW_INVALID_CERTIFICATES_KEY, true);
        }
        if (connection.username() != null)
        {
            session.setCatalogProperty(alias, MongoCatalog.AUTH_USERNAME_KEY, connection.username());
            session.setCatalogProperty(alias, MongoCatalog.AUTH_PASSWORD_KEY, password);
            session.setCatalogProperty(alias, MongoCatalog.AUTH_DATABASE_KEY, connection.effectiveAuthDatabase());
        }
    }

    @Override
    public void clearProperties(IQuerySession session, String alias, Map<String, Object> inputProperties)
    {
        clearCatalogProperties(session, alias);
    }

    /**
     * What a run changed that the file's catalog panel should show: a {@code connectionId} the query set itself ({@code use mongo.connectionId = 'other'}), or a connection string it set that is
     * exactly one enabled connection's. Any other connection string is left as an override for that run; the next run connects with the picked connection again.
     */
    @Override
    public Map<String, Object> buildCatalogPatch(IQuerySession session, String alias, Map<String, Object> inputProperties)
    {
        Map<String, Object> changed = new LinkedHashMap<>(PayloadbuilderCatalogProviderContributor.compareInputProperties(session, alias, inputProperties));
        addSetByQuery(session, alias, inputProperties, changed, KEY_CONNECTION_ID);
        if (changed.containsKey(KEY_CONNECTION_ID))
        {
            return changed;
        }
        ValueVector value = session.getCatalogProperty(alias, MongoCatalog.CONNECTIONSTRING_KEY);
        String connectionString = value == null
                || value.size() == 0
                || value.isNull(0) ? null
                        : value.valueAsString(0);
        // Null when the file has no connection selected: the query's own connection string is then the one to show
        String connectionId = stringValue(inputProperties, KEY_CONNECTION_ID);
        if (connectionString == null)
        {
            return changed;
        }
        List<MongoConnectionSettings> matches = clients.allSettings()
                .stream()
                .filter(MongoConnectionSettings::enabled)
                .filter(connection -> connectionString.equals(catalogConnectionString(connection)))
                .toList();
        if (matches.size() == 1
                && matches.stream()
                        .noneMatch(connection -> connection.connectionId()
                                .equals(connectionId)))
        {
            changed.put(KEY_CONNECTION_ID, matches.get(0)
                    .connectionId());
        }
        return changed;
    }

    /** The connection string payloadbuilder's catalog connects with: hosts and options as the plugin's own client uses them, plus TLS, which the plugin's client sets in code. */
    static String catalogConnectionString(MongoConnectionSettings connection)
    {
        String connectionString = connection.connectionString();
        if (!connection.tls())
        {
            return connectionString;
        }
        return connectionString + (connectionString.contains("?") ? "&"
                : "?") + "tls=true";
    }

    /**
     * Adds to {@code changed} each of the panel's {@code keys} that the file didn't send (none selected, or empty) but the query set with {@code use}, e.g. {@code use es.index = 'filebeat-*'}:
     * {@code compareInputProperties} compares only the keys that were sent.
     */
    private static void addSetByQuery(IQuerySession session, String alias, Map<String, Object> inputProperties, Map<String, Object> changed, String... keys)
    {
        for (String key : keys)
        {
            if (inputProperties.containsKey(key))
            {
                continue;
            }
            ValueVector value = session.getCatalogProperty(alias, key);
            String text = value == null
                    || value.size() == 0
                    || value.isNull(0) ? null
                            : value.valueAsString(0);
            if (text != null
                    && !text.isBlank())
            {
                changed.put(key, text);
            }
        }
    }

    private static void clearCatalogProperties(IQuerySession session, String alias)
    {
        session.setCatalogProperty(alias, KEY_CONNECTION_ID, (Object) null);
        session.setCatalogProperty(alias, MongoCatalog.CONNECTIONSTRING_KEY, (Object) null);
        session.setCatalogProperty(alias, MongoCatalog.AUTH_USERNAME_KEY, (Object) null);
        session.setCatalogProperty(alias, MongoCatalog.AUTH_PASSWORD_KEY, (Object) null);
        session.setCatalogProperty(alias, MongoCatalog.AUTH_DATABASE_KEY, (Object) null);
        session.setCatalogProperty(alias, MongoCatalog.TLS_ALLOW_INVALID_CERTIFICATES_KEY, (Object) null);
    }
}
