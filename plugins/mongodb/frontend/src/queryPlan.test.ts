import { describe, expect, it, vi } from "vitest";
import type { GraphVertex } from "@queryeer/api/graph";
import type { PluginContext } from "@queryeer/api/plugin/Plugin";
import type { NativeQueryPlanSupport } from "@queryeer/api/queryengine/NativeQueryEngineExtension";
import { ENGINE_ID } from "./constants.js";
import { MONGO_PLAN_COMPARE, mongoPlanMatchKey, registerQueryPlanSupport } from "./queryPlan.js";

/** A vertex as ExplainGraph draws it: the stage name as label, details and execution property groups. */
function vertex(id: string, label: string, index?: string, execution: Record<string, number> = {}): GraphVertex {
  return {
    id,
    label,
    properties: [
      { id: "details", label: "Details", properties: index === undefined ? [] : [{ id: "index", label: "Index", value: index }] },
      { id: "execution", label: "Execution", properties: Object.entries(execution).map(([propertyId, value]) => ({ id: propertyId, label: propertyId, value })) }
    ]
  };
}

describe("registerQueryPlanSupport", () => {
  it("registers core's plan support for the MongoDB engine, with its compare", () => {
    const dispose = vi.fn();
    const register = vi.fn((_engineId: string, _support: NativeQueryPlanSupport) => ({ dispose }));
    const context = { queryEngines: { registerQueryPlanSupport: register } } as unknown as PluginContext;

    const disposable = registerQueryPlanSupport(context);

    expect(register).toHaveBeenCalledTimes(1);
    const [engineId, support] = register.mock.calls[0]!;
    expect(engineId).toBe(ENGINE_ID);
    expect(support.supportsQueryPlan({} as never)).toBe(true);
    expect(support.compare).toBe(MONGO_PLAN_COMPARE);
    disposable.dispose();
    expect(dispose).toHaveBeenCalled();
  });
});

describe("MONGO_PLAN_COMPARE", () => {
  it("compares ExplainGraph's execution counts", () => {
    expect(MONGO_PLAN_COMPARE.metrics).toEqual([
      { propertyId: "docsExamined", direction: "lowerIsBetter", absoluteMinimum: 100 },
      { propertyId: "keysExamined", direction: "lowerIsBetter", absoluteMinimum: 100 },
      { propertyId: "time", direction: "lowerIsBetter", absoluteMinimum: 10 },
      { propertyId: "returned", direction: "neutral" }
    ]);
    expect(MONGO_PLAN_COMPARE.matchKey).toBe(mongoPlanMatchKey);
  });
});

describe("mongoPlanMatchKey", () => {
  it("is the stage with its index, the same for the same stage in two plans whatever their vertex ids", () => {
    const a = vertex("s3", "IXSCAN", "customerId_1", { keysExamined: 10 });
    const b = vertex("s7", "IXSCAN", "customerId_1", { keysExamined: 5000 });
    expect(mongoPlanMatchKey(a)).toBe("IXSCAN|customerId_1");
    expect(mongoPlanMatchKey(b)).toBe(mongoPlanMatchKey(a));
  });

  it("tells apart scans of different indexes, and the same index in different stages", () => {
    expect(mongoPlanMatchKey(vertex("s1", "IXSCAN", "a_1"))).not.toBe(mongoPlanMatchKey(vertex("s1", "IXSCAN", "b_1")));
    expect(mongoPlanMatchKey(vertex("s1", "IXSCAN", "a_1"))).not.toBe(mongoPlanMatchKey(vertex("s1", "COUNT_SCAN", "a_1")));
  });

  it("keys a pipeline stage by the indexes it used", () => {
    expect(mongoPlanMatchKey(vertex("s4", "$lookup", "_id_, sku_1"))).toBe("$lookup|_id_, sku_1");
  });

  it("is undefined for a stage without an index, never the vertex id", () => {
    expect(mongoPlanMatchKey(vertex("s1", "COLLSCAN"))).toBeUndefined();
    expect(mongoPlanMatchKey(vertex("s2", "FETCH", ""))).toBeUndefined();
    expect(mongoPlanMatchKey({ id: "s5", label: "SORT" })).toBeUndefined();
  });
});
