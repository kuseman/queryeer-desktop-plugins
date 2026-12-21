package com.queryeer.backend.plugin.jdbc.payloadbuilder;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.Mockito.CALLS_REAL_METHODS;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import java.util.ArrayList;
import java.util.List;

import org.junit.jupiter.api.Test;

import com.queryeer.backend.api.BackendPluginContext;
import com.queryeer.backend.api.DependencyExtension;
import com.queryeer.backend.api.LoggerService;
import com.queryeer.backend.api.PluginServiceRegistry;
import com.queryeer.backend.plugin.jdbc.JdbcBackendPlugin;
import com.queryeer.backend.queryengine.jdbc.JdbcRuntimeService;
import com.queryeer.backend.queryengine.jdbc.JdbcSqlEditorServices;
import com.queryeer.backend.queryengine.payloadbuilder.PayloadbuilderCatalogProviderContributor;
import com.queryeer.backend.queryengine.payloadbuilder.PayloadbuilderCatalogProviderRegistry;

class PayloadbuilderJdbcCatalogTest
{
    private static final JdbcCatalogServices SERVICES = new JdbcCatalogServices(mock(JdbcRuntimeService.class), mock(JdbcSqlEditorServices.class));

    @Test
    void registersTheJdbcCatalogWithPayloadbuilder()
    {
        List<PayloadbuilderCatalogProviderContributor> registered = new ArrayList<>();

        boolean ran = DependencyExtension.whenDependencyActive(context(true, registered::add), JdbcBackendPlugin.PAYLOADBUILDER_PLUGIN_ID, JdbcBackendPlugin.PAYLOADBUILDER_CATALOG_EXTENSION,
                SERVICES);

        assertTrue(ran);
        assertEquals(1, registered.size());
        assertEquals("jdbc", registered.get(0)
                .catalogId());
    }

    @Test
    void registersNothingWithoutPayloadbuilder()
    {
        List<PayloadbuilderCatalogProviderContributor> registered = new ArrayList<>();

        boolean ran = DependencyExtension.whenDependencyActive(context(false, registered::add), JdbcBackendPlugin.PAYLOADBUILDER_PLUGIN_ID, JdbcBackendPlugin.PAYLOADBUILDER_CATALOG_EXTENSION,
                SERVICES);

        assertFalse(ran);
        assertTrue(registered.isEmpty());
    }

    private static BackendPluginContext context(boolean payloadbuilderActive, PayloadbuilderCatalogProviderRegistry registry)
    {
        // require() is a default method over get()
        PluginServiceRegistry services = mock(PluginServiceRegistry.class, CALLS_REAL_METHODS);
        when(services.get(PayloadbuilderCatalogProviderRegistry.class)).thenReturn(registry);
        BackendPluginContext context = mock(BackendPluginContext.class);
        when(context.services()).thenReturn(services);
        when(context.logger()).thenReturn(mock(LoggerService.class));
        when(context.isDependencyActive(JdbcBackendPlugin.PAYLOADBUILDER_PLUGIN_ID)).thenReturn(payloadbuilderActive);
        return context;
    }
}
