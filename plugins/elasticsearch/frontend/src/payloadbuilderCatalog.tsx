import { useEffect, useRef, useState, type ComponentType } from "react";
import type { ComboboxProps } from "@queryeer/api/components/Combobox";
import type { Disposable } from "@queryeer/api/editor/EditorApi";
import type { PluginContext } from "@queryeer/api/plugin/Plugin";
import type { PluginBackend } from "@queryeer/api/plugin/PluginBackend";
import {
  PAYLOADBUILDER_SERVICE,
  type PayloadbuilderCatalogContribution,
  type PayloadbuilderCatalogPanelProps
} from "@queryeer/payloadbuilder-api";
import { connectionLabel, parseConnections, unavailableConnectionLabel, type ElasticsearchConnection } from "./connections.js";
import { ACTION_LIST_INDICES, CONNECTIONS_SETTING_ID, ELASTICSEARCH_CATALOG_ID, LIST_INDICES_TIMEOUT_MS } from "./constants.js";

/**
 * Offers the `elasticsearch` payloadbuilder catalog over this plugin's connections, when payloadbuilder is there. The
 * backend half (PayloadbuilderElasticsearchCatalog) does the same on the backend. Files store `{ connectionId, index? }`,
 * as with Queryeer's built-in catalog, so files that used it keep their connection once it's migrated. The index list
 * comes from the plugin's own backend action, not from payloadbuilder.
 */
export function registerPayloadbuilderCatalog(context: PluginContext, backend: PluginBackend): Disposable | undefined {
  return context.services.get(PAYLOADBUILDER_SERVICE)?.catalogs.registerContribution(
    elasticsearchCatalogContribution(() => parseConnections(context.settings.getValue(CONNECTIONS_SETTING_ID)), backend, context.components.Combobox)
  );
}

/** `Combobox` is Queryeer's (`context.components.Combobox`): its list isn't cut off by the catalog panel around it. */
export function elasticsearchCatalogContribution(
  connections: () => ElasticsearchConnection[],
  backend: PluginBackend,
  Combobox: ComponentType<ComboboxProps>
): PayloadbuilderCatalogContribution {
  // Indices are the cluster's, not the file's: kept per connection, so they survive the panel unmounting when another
  // file is shown, and every file on the same connection sees the last reload
  const indexCache = new Map<string, string[]>();
  return {
    catalogId: ELASTICSEARCH_CATALOG_ID,
    title: "Elasticsearch",
    defaultAlias: "es",
    allowMultiple: true,
    order: 10,
    filterPersistedProperties: (properties) => ({ connectionId: asText(properties.connectionId), index: asText(properties.index) }),
    resolveRuntimeProperties: (properties) => resolveRuntimeProperties(properties, connections()),
    renderPanel: (props) => (
      <ElasticsearchCatalogPanel {...props} connections={connections()} backend={backend} indexCache={indexCache} Combobox={Combobox} />
    )
  };
}

/** What a run sends to the backend: the connection, while it exists and is enabled, and the index if one is set. */
export function resolveRuntimeProperties(properties: Record<string, unknown>, connections: ElasticsearchConnection[]): Record<string, unknown> {
  const connectionId = asText(properties.connectionId);
  if (!connectionId || !connections.some((connection) => connection.enabled && connection.connectionId === connectionId)) {
    return {};
  }
  const index = asText(properties.index).trim();
  return index ? { connectionId, index } : { connectionId };
}

function ElasticsearchCatalogPanel({
  alias,
  properties,
  setProperty,
  connections: allConnections,
  backend,
  indexCache,
  Combobox
}: PayloadbuilderCatalogPanelProps & {
  connections: ElasticsearchConnection[];
  backend: PluginBackend;
  indexCache: Map<string, string[]>;
  Combobox: ComponentType<ComboboxProps>;
}): JSX.Element {
  // Only enabled connections can be picked; a disabled one is named only when a file still has it
  const connections = allConnections.filter((connection) => connection.enabled);
  const hasConfiguredConnectionProperty = Object.prototype.hasOwnProperty.call(properties, "connectionId");
  const configuredConnectionId = asText(properties.connectionId);
  const configuredConnection = connections.find((connection) => connection.connectionId === configuredConnectionId);
  const selectedConnection = configuredConnection ?? (!hasConfiguredConnectionProperty ? connections[0] : undefined);
  const selectedConnectionId = hasConfiguredConnectionProperty ? configuredConnectionId : (selectedConnection?.connectionId ?? "");
  const index = asText(properties.index);
  const [indices, setIndices] = useState<string[]>(() => indexCache.get(selectedConnectionId) ?? []);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | undefined>();
  // A reload that a later one or a connection change overtook doesn't apply its answer
  const generation = useRef(0);

  useEffect(() => {
    if (!hasConfiguredConnectionProperty && selectedConnectionId) {
      setProperty("connectionId", selectedConnectionId);
    }
  }, [hasConfiguredConnectionProperty, selectedConnectionId, setProperty]);

  useEffect(() => {
    generation.current += 1;
    setIndices(indexCache.get(selectedConnectionId) ?? []);
    setLoading(false);
    setError(undefined);
  }, [alias, selectedConnectionId, indexCache]);

  const loadIndices = async (): Promise<void> => {
    const current = ++generation.current;
    setLoading(true);
    setError(undefined);
    try {
      const result = await backend.invoke<{ indices?: unknown }>(ACTION_LIST_INDICES, { connectionId: selectedConnectionId }, { timeoutMs: LIST_INDICES_TIMEOUT_MS });
      if (current !== generation.current) {
        return;
      }
      const loaded = Array.isArray(result?.indices) ? result.indices.filter((name): name is string => typeof name === "string") : [];
      indexCache.set(selectedConnectionId, loaded);
      setIndices(loaded);
    } catch (loadError) {
      if (current === generation.current) {
        setError(loadError instanceof Error ? loadError.message : String(loadError));
      }
    } finally {
      if (current === generation.current) {
        setLoading(false);
      }
    }
  };

  return (
    <div className="payloadbuilder-catalog-fields">
      <label className="payloadbuilder-catalog-label" htmlFor={`com-queryeer-elasticsearch-catalog-connection-${alias}`}>
        Connection
      </label>
      <select
        id={`com-queryeer-elasticsearch-catalog-connection-${alias}`}
        className="payloadbuilder-catalog-select"
        // The id of a connection that can't be used, as the picked option itself can't show a tooltip when closed
        title={configuredConnectionId && !configuredConnection ? `Connection id ${configuredConnectionId}` : undefined}
        value={selectedConnectionId}
        disabled={connections.length === 0 || loading}
        onChange={(event) => setProperty("connectionId", event.currentTarget.value)}
      >
        <option value="">{connections.length === 0 ? "No Elasticsearch connections configured" : "Select connection"}</option>
        {configuredConnectionId && !configuredConnection && (
          // Disabled, deleted, or from a file older than this plugin; it stays picked, so a query doesn't run on another one
          <option value={configuredConnectionId} title={`Connection id ${configuredConnectionId}`}>
            {unavailableConnectionLabel(allConnections.find((connection) => connection.connectionId === configuredConnectionId))}
          </option>
        )}
        {connections.map((connection) => (
          <option key={connection.connectionId} value={connection.connectionId}>
            {connectionLabel(connection)}
          </option>
        ))}
      </select>

      <label className="payloadbuilder-catalog-label" htmlFor={`com-queryeer-elasticsearch-catalog-index-${alias}`}>
        Index (optional)
      </label>
      <IndexField
        Combobox={Combobox}
        id={`com-queryeer-elasticsearch-catalog-index-${alias}`}
        value={index}
        indices={indices}
        // Fetched for this connection, even if the cluster has none: opening the list doesn't fetch again
        listed={indexCache.has(selectedConnectionId)}
        loading={loading}
        canLoad={Boolean(configuredConnection)}
        // Opening the list loads it once; after an error, Reload indices tries again
        onLoad={() => {
          if (!error) {
            void loadIndices();
          }
        }}
        onChange={(next) => setProperty("index", next)}
      />

      <div className="payloadbuilder-settings-actions">
        <button type="button" className="payloadbuilder-catalog-button" disabled={loading || !configuredConnection} onClick={() => void loadIndices()}>
          {loading ? "Loading…" : "Reload indices"}
        </button>
      </div>

      {error && <div className="payloadbuilder-settings-error" role="alert">{error}</div>}
    </div>
  );
}

/** At most this many suggestions are shown; the count above them says how many matched. */
const MAX_SUGGESTIONS = 200;

/**
 * The indices that match what's typed: everything when it's empty, a wildcard match (`*`, `?`) when it's a pattern, as
 * Elasticsearch reads it, else the names that contain it. Case-insensitive, so `Filebeat` still finds `filebeat-8`.
 */
export function matchIndices(indices: string[], text: string): string[] {
  const query = text.trim().toLowerCase();
  if (!query) {
    return indices;
  }
  if (isPattern(query)) {
    const regex = new RegExp(`^${query.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".")}$`);
    return indices.filter((name) => regex.test(name.toLowerCase()));
  }
  return indices.filter((name) => name.toLowerCase().includes(query));
}

function isPattern(text: string): boolean {
  return /[*?]/.test(text);
}

/**
 * Free-text index with suggestions. Unlike a native datalist, it matches a pattern as a wildcard (so `filebeat-*` lists
 * the filebeat indices instead of nothing), says how many indices a pattern covers, and opening the list loads it when
 * it isn't loaded yet.
 */
function IndexField({
  Combobox,
  id,
  value,
  indices,
  listed,
  loading,
  canLoad,
  onLoad,
  onChange
}: {
  Combobox: ComponentType<ComboboxProps>;
  id: string;
  value: string;
  indices: string[];
  listed: boolean;
  loading: boolean;
  canLoad: boolean;
  onLoad: () => void;
  onChange: (value: string) => void;
}): JSX.Element {
  const matches = matchIndices(indices, value);
  const pattern = isPattern(value.trim());
  const loaded = indices.length > 0;

  let summary: string | undefined;
  if (loading && !loaded) {
    summary = "Loading indices…";
  } else if (listed && !loaded) {
    summary = "The cluster has no indices";
  } else if (!loaded) {
    summary = canLoad ? "Not loaded yet: use Reload indices" : "Select a connection to list indices";
  } else if (pattern) {
    summary = matches.length === 0 ? `${value.trim()} matches none of the ${indices.length} listed indices` : `${value.trim()} matches ${countLabel(matches.length)}`;
  } else if (matches.length === 0) {
    summary = `No index contains "${value.trim()}"`;
  } else if (matches.length > MAX_SUGGESTIONS) {
    summary = `${matches.length} matching, first ${MAX_SUGGESTIONS} shown`;
  }

  return (
    <div>
      <Combobox
        id={id}
        value={value}
        onChange={onChange}
        options={matches}
        // Matched here, as a wildcard pattern
        filter="none"
        maxOptions={MAX_SUGGESTIONS}
        summary={summary}
        onOpen={() => {
          if (!listed && canLoad && !loading) {
            onLoad();
          }
        }}
        placeholder={loaded ? "Index, alias, data stream or pattern" : "orders, logs-*, or reload to list them"}
        toggleLabel="Show indices"
        className="qes-index-field"
        inputClassName="payloadbuilder-catalog-input"
      />
      {pattern && loaded && <div className="qes-index-hint">{summary}</div>}
    </div>
  );
}

function countLabel(count: number): string {
  return count === 1 ? "1 index" : `${count} indices`;
}

function asText(value: unknown): string {
  return typeof value === "string" ? value : "";
}
