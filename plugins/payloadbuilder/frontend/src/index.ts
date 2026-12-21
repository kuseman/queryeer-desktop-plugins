import type { ExternalPluginModule } from "@queryeer/api/plugin/PluginModule";
import { coreQueryEnginePayloadbuilderPlugin } from "./plugin";

// The plugin's id, name, version and description come from plugin.json
export const pluginModule: ExternalPluginModule = {
  manifest: coreQueryEnginePayloadbuilderPlugin.manifest,
  plugin: coreQueryEnginePayloadbuilderPlugin
};
