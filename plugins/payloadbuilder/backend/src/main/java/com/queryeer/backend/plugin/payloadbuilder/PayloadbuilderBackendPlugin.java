package com.queryeer.backend.plugin.payloadbuilder;

import java.io.IOException;
import java.io.InputStream;
import java.io.UncheckedIOException;
import java.net.URL;
import java.nio.charset.StandardCharsets;

import org.apache.commons.io.IOUtils;

import com.queryeer.backend.api.BackendPlugin;
import com.queryeer.backend.api.BackendPluginContext;
import com.queryeer.backend.api.LargeValueStore;
import com.queryeer.backend.api.PluginDescriptor;
import com.queryeer.backend.api.parse.IncrementalParseSessionService;
import com.queryeer.backend.queryengine.sql.parser.TreeSitterSqlParseFunction;

import se.kuseman.payloadbuilder.core.Payloadbuilder;

public final class PayloadbuilderBackendPlugin implements BackendPlugin
{
    @Override
    public void activate(BackendPluginContext context, PluginDescriptor descriptor)
    {
        // The jdbc catalog comes from the JDBC plugin (queryengine.jdbc), which registers it here when payloadbuilder is there too
        PayloadbuilderCatalogProviderRegistry registry = PayloadbuilderCatalogProviderRegistry.defaults(context.logger()::info);

        // Register in PluginServiceRegistry so external plugins can contribute catalogs
        context.services()
                .register(com.queryeer.backend.queryengine.payloadbuilder.PayloadbuilderCatalogProviderRegistry.class, registry);

        LargeValueStore largeValueStore = context.services()
                .get(LargeValueStore.class);
        PayloadbuilderQueryEngineProvider provider = new PayloadbuilderQueryEngineProvider(context.config(), context.payloadMapper(), registry, context.services()
                .get(IncrementalParseSessionService.class), new TreeSitterSqlParseFunction(),
                largeValueStore != null ? largeValueStore
                        : LargeValueStore.inlineOnly());
        context.queryEngines()
                .register(provider);
        context.fileSessions()
                .register(provider);
        context.logger()
                .info("Activated payloadbuilder backend plugin");

        String changelog = changelog(changelog(), getPayloadbuilderChangeLog());
        if (changelog != null)
        {
            context.changelogs()
                    .registerChangelog(descriptor.id(), changelog);
        }
    }

    /** The plugin's own changelog, then the payloadbuilder library's under a heading of its own; either may be missing. */
    static String changelog(String plugin, String library)
    {
        if (library == null
                || library.isBlank())
        {
            return plugin;
        }
        // The library's file starts with a bare "Changelog" line above its "## [vX.Y.Z]" sections
        String sections = library.strip()
                .replaceFirst("^Changelog\\s*", "");
        String libraryPart = "# Payloadbuilder Library Changelog\n\n" + sections + "\n";
        return plugin != null ? plugin.stripTrailing() + "\n\n" + libraryPart
                : libraryPart;
    }

    /** The plugin's CHANGELOG.md, generated from git history by the build (pom.xml), or null when it is missing. */
    static String changelog()
    {
        try (InputStream stream = PayloadbuilderBackendPlugin.class.getResourceAsStream("CHANGELOG.md"))
        {
            return stream != null ? new String(stream.readAllBytes(), StandardCharsets.UTF_8)
                    : null;
        }
        catch (IOException e)
        {
            throw new UncheckedIOException(e);
        }
    }

    /** Payloadbuilder's changelog, or null when its jar has none: only its release build generates one, a locally built snapshot doesn't. */
    private String getPayloadbuilderChangeLog()
    {
        URL changelog = Payloadbuilder.class.getResource("/CHANGELOG.md");
        if (changelog == null)
        {
            return null;
        }
        try
        {
            return IOUtils.toString(changelog, StandardCharsets.UTF_8);
        }
        catch (IOException e)
        {
            return "";
        }
    }
}
