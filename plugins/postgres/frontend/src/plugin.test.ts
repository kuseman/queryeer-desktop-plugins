import { describe, expect, it, vi } from "vitest";
import type { PluginContext } from "@queryeer/api/plugin/Plugin";
import { JDBC_SERVICE } from "@queryeer/jdbc-api";
import { DIALECT_ID, PLUGIN_ID, POSTGRES_DRIVER, postgresPlugin } from "./plugin.js";

function createContext() {
  const dispose = vi.fn();
  const registration = vi.fn(() => ({ dispose }));
  const jdbc = { dialects: { registerDialect: vi.fn(() => ({ dispose })) }, treeActions: { registerTemplate: registration } };
  const context = {
    jdbcDrivers: { registerDriver: vi.fn() },
    jdbc,
    services: { require: vi.fn((key: string) => (key === JDBC_SERVICE ? jdbc : undefined)) },
    symbolActions: { registerTemplate: vi.fn(() => ({ dispose })) },
    whenExpressions: { registerTemplates: vi.fn(() => ({ dispose })) },
    queryEngines: { registerExecutionContextProvider: vi.fn(() => ({ dispose })) }
  };
  return { context, pluginContext: context as unknown as PluginContext, dispose };
}

describe("postgresPlugin", () => {
  it("registers pgJDBC for the postgres dialect", () => {
    const { context, pluginContext } = createContext();

    void postgresPlugin.activate(pluginContext);

    expect(context.jdbcDrivers.registerDriver).toHaveBeenCalledWith(POSTGRES_DRIVER);
    expect(POSTGRES_DRIVER).toMatchObject({ groupId: "org.postgresql", artifactId: "postgresql" });
    expect(POSTGRES_DRIVER.downloadPageUrl).toMatch(/^https:\/\//);
  });

  it("turns on query plans, leaving the plan commands to core", () => {
    const { context, pluginContext } = createContext();

    void postgresPlugin.activate(pluginContext);

    expect(context.jdbc.dialects.registerDialect).toHaveBeenCalledWith({ dialectId: DIALECT_ID, supportsQueryPlan: true });
    expect(context.queryEngines.registerExecutionContextProvider).not.toHaveBeenCalled();
  });

  it("registers its templates under the plugin's id, for postgres connections only", () => {
    const { context, pluginContext } = createContext();

    void postgresPlugin.activate(pluginContext);

    expect(context.jdbc.treeActions.registerTemplate).toHaveBeenCalledWith(expect.objectContaining({
      id: `${PLUGIN_ID}.treeAction.selectTop100`,
      action: expect.objectContaining({ when: expect.stringContaining(`node.dialectId == '${DIALECT_ID}'`) })
    }));
    expect(context.symbolActions.registerTemplate).toHaveBeenCalledWith(expect.objectContaining({
      id: `${PLUGIN_ID}.symbolAction.describe`,
      action: expect.objectContaining({ query: expect.stringContaining("symbol.attributes.name") })
    }));
    expect(context.whenExpressions.registerTemplates).toHaveBeenCalledWith([
      expect.objectContaining({ when: expect.stringContaining(`dialectId == '${DIALECT_ID}'`) })
    ]);
  });

  it("removes its registrations on deactivate", () => {
    const { pluginContext, dispose } = createContext();

    void postgresPlugin.activate(pluginContext);
    void postgresPlugin.deactivate?.();
    void postgresPlugin.deactivate?.();

    expect(dispose).toHaveBeenCalledTimes(4);
  });
});
