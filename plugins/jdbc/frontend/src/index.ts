import type { ExternalPluginModule } from "@queryeer/api/plugin/PluginModule";
import { coreQueryEngineJdbcPlugin } from "./plugin";

// The plugin's id, name, version and description come from plugin.json
export const pluginModule: ExternalPluginModule = {
  manifest: coreQueryEngineJdbcPlugin.manifest,
  plugin: coreQueryEngineJdbcPlugin
};
