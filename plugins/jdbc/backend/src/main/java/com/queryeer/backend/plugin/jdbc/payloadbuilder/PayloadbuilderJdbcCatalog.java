package com.queryeer.backend.plugin.jdbc.payloadbuilder;

import com.queryeer.backend.api.BackendPluginContext;
import com.queryeer.backend.api.DependencyExtension;
import com.queryeer.backend.queryengine.payloadbuilder.PayloadbuilderCatalogProviderRegistry;

/**
 * Registers payloadbuilder's {@code jdbc} catalog, over this plugin's connections. Started by the JDBC plugin through {@link DependencyExtension#whenDependencyActive}, so it loads only when
 * {@code queryengine.payloadbuilder} is in use (an optional dependency): the classes of this package are the only ones that refer to payloadbuilder types. Until 0.28 this was the built-in plugin
 * {@code queryengine.payloadbuilder.jdbc}.
 */
final class PayloadbuilderJdbcCatalog implements DependencyExtension<JdbcCatalogServices>
{
    @Override
    public void activate(BackendPluginContext context, JdbcCatalogServices services)
    {
        context.services()
                .require(PayloadbuilderCatalogProviderRegistry.class)
                .registerContributor(new JdbcCatalogProvider(services.runtime(), services.editorServices()));
    }
}
