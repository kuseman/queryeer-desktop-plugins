package com.queryeer.plugin.mongodb;

import java.io.IOException;
import java.io.InputStream;
import java.io.UncheckedIOException;
import java.nio.charset.StandardCharsets;
import java.util.Map;

import com.mongodb.client.MongoClient;
import com.queryeer.backend.api.BackendPlugin;
import com.queryeer.backend.api.BackendPluginContext;
import com.queryeer.backend.api.DependencyExtension;
import com.queryeer.backend.api.LargeValueStore;
import com.queryeer.backend.api.PluginDescriptor;
import com.queryeer.backend.api.metadata.MetadataCache;
import com.queryeer.backend.api.metadata.MetadataCachePolicy;

/** Backend entry point for the MongoDB plugin ({@code plugin.json} {@code backend.entrypointClass}). */
public final class MongoBackendPlugin implements BackendPlugin
{
    public static final String ENGINE_ID = "mongodb";
    /** An optional dependency (plugin.json): with it, this plugin's connections also serve payloadbuilder's mongodb catalog. */
    static final String PAYLOADBUILDER_PLUGIN_ID = "queryengine.payloadbuilder";
    /** Named, not referenced, so payloadbuilder's classes load only when it is in use. */
    static final String PAYLOADBUILDER_CATALOG_EXTENSION = "com.queryeer.plugin.mongodb.PayloadbuilderMongoCatalog";

    private MongoClientCache clients;
    private MongoQueryEngineProvider provider;

    @Override
    public void activate(BackendPluginContext context, PluginDescriptor descriptor) throws Exception
    {
        LargeValueStore largeValues = context.services()
                .get(LargeValueStore.class);
        if (largeValues == null)
        {
            largeValues = LargeValueStore.inlineOnly();
        }

        FileConnections fileConnections = new FileConnections();
        clients = new MongoClientCache(context.config(), context.logger());
        // Databases, collections, sampled fields and indexes, kept fresh in the background and on disk by Queryeer (0.26).
        // It closes before deactivate, so its crawls may use the clients closed there.
        MetadataCache metadata = context.metadataCache()
                .register(new MongoMetadataCrawler(clients), MetadataCachePolicy.defaults());
        provider = new MongoQueryEngineProvider(clients, fileConnections, largeValues, metadata, context.logger());

        context.fileSessions()
                .register(fileConnections);
        context.queryEngines()
                .register(provider);
        // The server overview dashboard (Queryeer 0.26 core.timeseries), sampled by the frontend
        context.actions()
                .register(MongoOverview.ACTION_INFO, payload -> MongoOverview.info(client(payload)));
        context.actions()
                .register(MongoOverview.ACTION_SAMPLE, payload -> MongoOverview.sample(client(payload)));
        // A failing catalog extension is logged, and the MongoDB engine works without it
        DependencyExtension.whenDependencyActive(context, PAYLOADBUILDER_PLUGIN_ID, PAYLOADBUILDER_CATALOG_EXTENSION, new MongoServices(clients, metadata));
        String changelog = changelog();
        if (changelog != null)
        {
            context.changelogs()
                    .registerChangelog(descriptor.id(), changelog);
        }
        context.logger()
                .info("MongoDB plugin " + descriptor.version() + " activated");
    }

    /** The client of the payload's {@code connectionId}. */
    private MongoClient client(Object payload)
    {
        Object connectionId = payload instanceof Map<?, ?> map ? map.get("connectionId")
                : null;
        if (!(connectionId instanceof String id)
                || id.isBlank())
        {
            throw new IllegalArgumentException("A connectionId is required");
        }
        return clients.get(id)
                .client();
    }

    /** The plugin's CHANGELOG.md, generated from git history by the build (pom.xml), or null when it is missing. */
    static String changelog()
    {
        try (InputStream stream = MongoBackendPlugin.class.getResourceAsStream("CHANGELOG.md"))
        {
            return stream != null ? new String(stream.readAllBytes(), StandardCharsets.UTF_8)
                    : null;
        }
        catch (IOException e)
        {
            throw new UncheckedIOException(e);
        }
    }

    @Override
    public void deactivate()
    {
        if (provider != null)
        {
            provider.shutdown();
        }
        if (clients != null)
        {
            clients.close();
        }
    }
}
