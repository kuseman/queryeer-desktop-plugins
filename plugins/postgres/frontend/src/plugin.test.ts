import { describe, expect, it, vi } from "vitest";
import type { PluginContext } from "@queryeer/api/plugin/Plugin";
import { JDBC_SERVICE } from "@queryeer/jdbc-api";
import type { GraphVertex } from "@queryeer/api/graph/GraphDocument";
import { DIALECT_ID, PLUGIN_ID, POSTGRES_DRIVER, POSTGRES_PLAN_COMPARE, postgresPlugin } from "./plugin.js";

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

function vertex(id: string, label: string, object: Record<string, string>): GraphVertex {
  return { id, label, properties: [{ id: "object", label: "Object", properties: Object.entries(object).map(([key, value]) => ({ id: key, label: key, value })) }] };
}

describe("POSTGRES_PLAN_COMPARE", () => {
  const matchKey = POSTGRES_PLAN_COMPARE.matchKey!;

  it("matches an operator by node type, table and index, never by vertex id", () => {
    const before = vertex("3", "Index Scan", { table: "orders", index: "orders_pkey" });
    const after = vertex("7", "Index Scan", { table: "orders", index: "orders_pkey" });

    expect(matchKey(before)).toBe("Index Scan|orders|orders_pkey");
    expect(matchKey(after)).toBe(matchKey(before));
  });

  it("tells index scans of different tables or indexes apart", () => {
    const orders = matchKey(vertex("1", "Index Scan", { table: "orders", index: "orders_pkey" }));

    expect(matchKey(vertex("1", "Index Scan", { table: "customers", index: "customers_pkey" }))).not.toBe(orders);
    expect(matchKey(vertex("1", "Index Scan", { table: "orders", index: "orders_created_idx" }))).not.toBe(orders);
  });

  it("uses a function or CTE when there's no relation, and has no key without an object", () => {
    expect(matchKey(vertex("1", "Function Scan", { functionName: "generate_series" }))).toBe("Function Scan|generate_series|");
    expect(matchKey(vertex("1", "CTE Scan", { cteName: "recent" }))).toBe("CTE Scan|recent|");
    expect(matchKey({ id: "1", label: "Hash Join" })).toBeUndefined();
  });

  it("compares the converter's own cost, rows and time properties", () => {
    expect(POSTGRES_PLAN_COMPARE.metrics?.map((metric) => metric.propertyId)).toEqual(["totalCost", "planRows", "costPercent", "actualTotal", "actualLoops"]);
  });
});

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

    expect(context.jdbc.dialects.registerDialect).toHaveBeenCalledWith({ dialectId: DIALECT_ID, supportsQueryPlan: true, queryPlanCompare: POSTGRES_PLAN_COMPARE });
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
