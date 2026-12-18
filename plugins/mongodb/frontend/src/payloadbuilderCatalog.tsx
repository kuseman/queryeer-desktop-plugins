import { useEffect } from "react";
import type { Disposable } from "@queryeer/api/editor/EditorApi";
import type { PluginContext } from "@queryeer/api/plugin/Plugin";
import {
  PAYLOADBUILDER_SERVICE,
  type PayloadbuilderCatalogContribution,
  type PayloadbuilderCatalogPanelProps
} from "@queryeer/payloadbuilder-api";
import { connectionLabel, parseConnections, unavailableConnectionLabel, type MongoConnection } from "./connections.js";
import { CONNECTIONS_SETTING_ID } from "./constants.js";

/** The frontend plugin of Queryeer's payloadbuilder engine; an optional dependency of this plugin. */
export const PAYLOADBUILDER_PLUGIN_ID = "core.queryengine.payloadbuilder";
/** The same id as Queryeer's built-in catalog, so files that use it keep working; this one replaces it. */
export const MONGODB_CATALOG_ID = "mongodb";

/**
 * Offers the `mongodb` payloadbuilder catalog over this plugin's connections, when payloadbuilder is there. The
 * backend half (PayloadbuilderMongoCatalog) does the same on the backend. Files store `{ connectionId }`.
 */
export function registerPayloadbuilderCatalog(context: PluginContext): Disposable | undefined {
  return context.services.get(PAYLOADBUILDER_SERVICE)?.catalogs.registerContribution(
    mongoCatalogContribution(() => parseConnections(context.settings.getValue(CONNECTIONS_SETTING_ID)))
  );
}

export function mongoCatalogContribution(connections: () => MongoConnection[]): PayloadbuilderCatalogContribution {
  return {
    catalogId: MONGODB_CATALOG_ID,
    title: "MongoDB",
    defaultAlias: "mongo",
    allowMultiple: true,
    order: 17,
    filterPersistedProperties: (properties) => ({ connectionId: asText(properties.connectionId) }),
    resolveRuntimeProperties: (properties) => resolveRuntimeProperties(properties, connections()),
    renderPanel: (props) => <MongoCatalogPanel {...props} connections={connections()} />
  };
}

/** What a run sends to the backend: the connection, while it exists and is enabled. */
export function resolveRuntimeProperties(properties: Record<string, unknown>, connections: MongoConnection[]): Record<string, unknown> {
  const connectionId = asText(properties.connectionId);
  if (!connectionId) {
    return {};
  }
  return connections.some((connection) => connection.enabled && connection.connectionId === connectionId) ? { connectionId } : {};
}

function MongoCatalogPanel({
  alias,
  properties,
  setProperty,
  connections: allConnections
}: PayloadbuilderCatalogPanelProps & { connections: MongoConnection[] }): JSX.Element {
  // Only enabled connections can be picked; a disabled one is named only when a file still has it
  const connections = allConnections.filter((connection) => connection.enabled);
  const hasConfiguredConnectionProperty = Object.prototype.hasOwnProperty.call(properties, "connectionId");
  const configuredConnectionId = asText(properties.connectionId);
  const configuredConnection = connections.find((connection) => connection.connectionId === configuredConnectionId);
  const selectedConnection = configuredConnection ?? (!hasConfiguredConnectionProperty ? connections[0] : undefined);
  const selectedConnectionId = hasConfiguredConnectionProperty ? configuredConnectionId : (selectedConnection?.connectionId ?? "");

  useEffect(() => {
    if (!hasConfiguredConnectionProperty && selectedConnectionId) {
      setProperty("connectionId", selectedConnectionId);
    }
  }, [hasConfiguredConnectionProperty, selectedConnectionId, setProperty]);

  return (
    <div className="payloadbuilder-catalog-fields">
      <label className="payloadbuilder-catalog-label" htmlFor={`com-queryeer-mongodb-catalog-connection-${alias}`}>
        Connection
      </label>
      <select
        id={`com-queryeer-mongodb-catalog-connection-${alias}`}
        className="payloadbuilder-catalog-select"
        // The id of a connection that can't be used, as the picked option itself can't show a tooltip when closed
        title={configuredConnectionId && !configuredConnection ? `Connection id ${configuredConnectionId}` : undefined}
        value={selectedConnectionId}
        disabled={connections.length === 0}
        onChange={(event) => setProperty("connectionId", event.currentTarget.value)}
      >
        <option value="">{connections.length === 0 ? "No MongoDB connections configured" : "Select connection"}</option>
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
    </div>
  );
}

function asText(value: unknown): string {
  return typeof value === "string" ? value : "";
}
