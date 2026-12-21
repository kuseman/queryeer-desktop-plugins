import JdbcConnectionsPanel from "./JdbcConnectionsPanel.css";
import JdbcPanel from "./JdbcPanel.css";
import JdbcSchemaCachePanel from "./JdbcSchemaCachePanel.css";
import SchemaTableNode from "./SchemaTableNode.css";
import jdbc_navigation from "./jdbc-navigation.css";
import jdbc_settings from "./jdbc-settings.css";
import tree_action_settings from "./tree-action-settings.css";

const STYLE_ELEMENT_ID = "queryeer-jdbc-styles";

/** Adds the plugin's styles to the page, once: esbuild bundles each .css file as text. */
export function injectStyles(): void {
  if (document.getElementById(STYLE_ELEMENT_ID)) {
    return;
  }
  const style = document.createElement("style");
  style.id = STYLE_ELEMENT_ID;
  style.textContent = [JdbcConnectionsPanel, JdbcPanel, JdbcSchemaCachePanel, SchemaTableNode, jdbc_navigation, jdbc_settings, tree_action_settings].join("\n");
  document.head.appendChild(style);
}
