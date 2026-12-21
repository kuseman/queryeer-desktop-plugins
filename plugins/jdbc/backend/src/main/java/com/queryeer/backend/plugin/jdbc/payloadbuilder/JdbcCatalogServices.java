package com.queryeer.backend.plugin.jdbc.payloadbuilder;

import com.queryeer.backend.queryengine.jdbc.JdbcRuntimeService;
import com.queryeer.backend.queryengine.jdbc.JdbcSqlEditorServices;

/** What the payloadbuilder {@code jdbc} catalog uses from this plugin. Refers to no payloadbuilder type, so the JDBC plugin loads it whether payloadbuilder is there or not. */
public record JdbcCatalogServices(JdbcRuntimeService runtime, JdbcSqlEditorServices editorServices)
{
}
