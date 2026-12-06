import type { Disposable } from "@queryeer/api/editor/EditorApi";
import type { PluginContext } from "@queryeer/api/plugin/Plugin";
import { useEffect, useState } from "react";
import { parseConnections } from "./connections.js";
import { CONNECTIONS_SETTING_ID, PLUGIN_ID } from "./constants.js";

/** The welcome page's Connect entry while there are no Elasticsearch connections: it opens their settings. Needs Queryeer 0.26. */
export function ConnectWelcome({ context }: { context: Pick<PluginContext, "settings"> }): JSX.Element | null {
  const count = () => parseConnections(context.settings.getValue(CONNECTIONS_SETTING_ID)).length;
  const [connections, setConnections] = useState(count);
  // Goes once a connection is added
  useEffect(() => {
    const subscription = context.settings.subscribe(() => setConnections(count()));
    return () => subscription.dispose();
  }, [context]);
  if (connections > 0) {
    return null;
  }
  return (
    <button type="button" className="welcome-link" onClick={() => context.settings.open(CONNECTIONS_SETTING_ID)}>
      <span className="codicon codicon-database" aria-hidden="true" />
      <span className="welcome-link-label">Add an Elasticsearch Connection...</span>
    </button>
  );
}

/** Adds the entry to the welcome page's Connect section, after core's database connections. */
export function registerConnectWelcome(context: PluginContext): Disposable {
  return context.layout.registerWelcome({
    id: `${PLUGIN_ID}.welcome.connect`,
    section: "connect",
    order: 20,
    render: () => <ConnectWelcome context={context} />
  });
}
