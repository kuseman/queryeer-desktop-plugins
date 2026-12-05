import { useCallback, useEffect, useState } from "react";
import type { PluginContext } from "@queryeer/api/plugin/Plugin";
import type { FileEntity } from "@queryeer/api/files/FileEntity";
import { readSelectedDatabase, resolveConnection, type SelectedDatabase } from "./binding.js";
import { connectionLabel, parseConnections, type MongoConnection } from "./connections.js";
import { CONNECTIONS_SETTING_ID, DATABASE_STATE_KEY, ENGINE_ID } from "./constants.js";
import { MongoExplorer } from "./MongoExplorer.js";
import { databasesOf, refreshDatabases, subscribeMetadata } from "./mongoMetadata.js";
import { openOverview } from "./overviewDashboard.js";

/** Re-renders on settings, file and metadata changes, and returns the current connection state for a file. */
function useMongoFileState(context: PluginContext, file: FileEntity | undefined): {
  current: FileEntity | undefined;
  connections: MongoConnection[];
  connection: MongoConnection | undefined;
  selectedDatabase: string;
  rerender: () => void;
} {
  const [, setVersion] = useState(0);
  const rerender = useCallback(() => setVersion((v) => v + 1), []);

  useEffect(() => {
    const settingsSubscription = context.settings.subscribe(rerender);
    const filesSubscription = context.files.subscribe(rerender);
    const unsubscribeMetadata = subscribeMetadata(rerender);
    return () => {
      settingsSubscription.dispose();
      filesSubscription.dispose();
      unsubscribeMetadata();
    };
  }, [context, rerender]);

  const connections = parseConnections(context.settings.getValue(CONNECTIONS_SETTING_ID));
  const current = file ? context.files.getFile(file.fileId) ?? file : undefined;
  const connection = resolveConnection(current, connections);
  const selected = current ? readSelectedDatabase(context.files.getEditorState(current.fileId, DATABASE_STATE_KEY)) : undefined;
  const selectedDatabase = selected && connection && selected.connectionId === connection.connectionId ? selected.database : "";
  return { current, connections, connection, selectedDatabase, rerender };
}

/**
 * Sidebar view shown for MongoDB query files (layout.registerView with a MIME `when` expression, like JDBC's "SQL Databases" view).
 * Holds the file's connection and database pickers and the explorer tree. The query bar is in the query editor's header.
 */
export function MongoConnectionView({ context, file }: { context: PluginContext; file: FileEntity | undefined }): JSX.Element {
  const { current, connections, connection, selectedDatabase, rerender } = useMongoFileState(context, file);
  // From the metadata cache, crawled the first time a connection is shown
  const databases = current && connection ? databasesOf(context, connection.connectionId) : undefined;

  if (!current) {
    return <div className="qmongo-view qmongo-muted">Open a MongoDB query file.</div>;
  }

  const enabled = connections.filter((c) => c.enabled);
  if (enabled.length === 0) {
    return (
      <div className="qmongo-view">
        <div className="qmongo-muted">No MongoDB connections yet.</div>
        <button type="button" className="qmongo-button" onClick={() => context.settings.open(CONNECTIONS_SETTING_ID)}>
          Add connection…
        </button>
      </div>
    );
  }

  const onConnectionChange = (connectionId: string): void => {
    context.files.setEditorState(current.fileId, DATABASE_STATE_KEY, undefined);
    void context.fileMediator.bindEngine(current.fileId, ENGINE_ID, connectionId || undefined).then(rerender);
  };

  const onDatabaseChange = (database: string): void => {
    if (!connection) {
      return;
    }
    const next: SelectedDatabase | undefined = database ? { connectionId: connection.connectionId, database } : undefined;
    context.files.setEditorState(current.fileId, DATABASE_STATE_KEY, next);
    rerender();
  };

  const databaseOptions = databases?.status === "loaded" ? [...databases.items] : [];
  if (selectedDatabase && !databaseOptions.includes(selectedDatabase)) {
    databaseOptions.unshift(selectedDatabase);
  }

  return (
    <div className="qmongo-view">
      <label className="qmongo-label" htmlFor="qmongo-view-connection">Connection</label>
      <div className="qmongo-row">
        <select id="qmongo-view-connection" className="qmongo-input" value={connection?.connectionId ?? ""} onChange={(e) => onConnectionChange(e.target.value)}>
          {!connection && <option value="">Select connection…</option>}
          {enabled.map((c) => (
            <option key={c.connectionId} value={c.connectionId}>{connectionLabel(c)}</option>
          ))}
        </select>
        {connection && (
          <button
            type="button"
            className="qmongo-button"
            title="Server overview: live operations, latency, connections, cache, queues and replication lag"
            onClick={() => {
              openOverview(context, connection.connectionId).catch((error: unknown) =>
                context.notifications.notify({ title: "MongoDB", message: `Could not open the overview: ${error instanceof Error ? error.message : String(error)}`, severity: "error" })
              );
            }}
          >
            Overview
          </button>
        )}
      </div>

      {connection && (
        <>
          <label className="qmongo-label" htmlFor="qmongo-view-database">Database</label>
          <div className="qmongo-row">
            <select id="qmongo-view-database" className="qmongo-input" value={selectedDatabase} onChange={(e) => onDatabaseChange(e.target.value)}>
              <option value="">{connection.defaultDatabase ? `${connection.defaultDatabase} (connection default)` : "None (use \"$db\" in commands)"}</option>
              {databaseOptions.map((name) => (
                <option key={name} value={name}>{name}</option>
              ))}
            </select>
            <button
              type="button"
              className="qmongo-button"
              title="Refresh databases"
              disabled={databases?.status === "loading"}
              onClick={() => refreshDatabases(context, connection.connectionId)}
            >
              {databases?.status === "loading" ? "…" : "↻"}
            </button>
          </div>
          {databases?.status === "error" && <div className="qmongo-error">Could not list databases: {databases.message}</div>}

          <div className="qmongo-label qmongo-tree-heading">Explorer</div>
          {databases?.status === "loaded" ? (
            <MongoExplorer context={context} connectionId={connection.connectionId} databases={databases.items} />
          ) : databases?.status === "error" ? null : (
            <div className="qmongo-muted">Loading databases…</div>
          )}
        </>
      )}
    </div>
  );
}

/** Read-only "connection | database" label in the query editor status bar, like JDBC's JdbcConnectionStatus. */
export function MongoStatusLabel({ context, file }: { context: PluginContext; file: FileEntity | undefined }): JSX.Element | null {
  const { connection, selectedDatabase } = useMongoFileState(context, file);
  if (!connection) {
    return <span className="qmongo-muted">MongoDB: no connection</span>;
  }
  const database = selectedDatabase || connection.defaultDatabase;
  return <span style={connection.color ? { color: connection.color } : undefined}>{connectionLabel(connection)}{database ? ` | ${database}` : ""}</span>;
}
