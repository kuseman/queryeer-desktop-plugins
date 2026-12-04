package com.queryeer.plugin.mongodb;

import com.queryeer.backend.api.metadata.MetadataCache;

/** What the plugin hands its payloadbuilder catalog extension: its connections' clients, and its metadata cache (sampled fields for completion). */
record MongoServices(MongoClientCache clients, MetadataCache metadata)
{
}
