import type { Disposable } from "@queryeer/api/editor/EditorApi";
import type { GraphVertex } from "@queryeer/api/graph";
import type { PluginContext } from "@queryeer/api/plugin/Plugin";
import type { QueryPlanCompareSupport } from "@queryeer/api/queryengine/NativeQueryEngineExtension";
import { ENGINE_ID } from "./constants.js";

/** The first property with this id in any of the vertex's property groups. */
function vertexProperty(vertex: GraphVertex, propertyId: string): unknown {
  for (const group of vertex.properties ?? []) {
    const property = group.properties.find((candidate) => candidate.id === propertyId);
    if (property) {
      return property.value;
    }
  }
  return undefined;
}

/**
 * The same stage on the same index in two plans: the stage name (the vertex label, e.g. `IXSCAN`, `$lookup`) with the
 * `index` property `ExplainGraph` gives (an `IXSCAN`'s `indexName`, a pipeline stage's indexes used). `undefined` for a
 * stage without an index, so core matches it by its stage name and place in the tree. Never the vertex id (`s1`, `s2`,
 * ...), which is only its place in one plan.
 */
export function mongoPlanMatchKey(vertex: GraphVertex): string | undefined {
  const index = vertexProperty(vertex, "index");
  return typeof index === "string" && index.length > 0 ? `${vertex.label}|${index}` : undefined;
}

/**
 * How Compare Query Plans compares MongoDB plans. The metrics are the ids of `ExplainGraph`'s `execution` group:
 * `docsExamined`, `keysExamined`, `time` (`executionTimeMillisEstimate`, in ms) and `returned` (`nReturned`).
 */
export const MONGO_PLAN_COMPARE: QueryPlanCompareSupport = {
  metrics: [
    { propertyId: "docsExamined", direction: "lowerIsBetter", absoluteMinimum: 100 },
    { propertyId: "keysExamined", direction: "lowerIsBetter", absoluteMinimum: 100 },
    { propertyId: "time", direction: "lowerIsBetter", absoluteMinimum: 10 },
    { propertyId: "returned", direction: "neutral" }
  ],
  matchKey: mongoPlanMatchKey
};

/**
 * Turns on core's Estimated Plan and Actual Plan (and Compare Query Plans) for MongoDB files. Core sets the run's
 * intent (`plan.estimated` / `plan.actual`) and requests the `plan` graph artifact; the backend answers it with an
 * explain (`queryPlanner` / `executionStats`) drawn by `ExplainGraph`.
 */
export function registerQueryPlanSupport(context: PluginContext): Disposable {
  return context.queryEngines.registerQueryPlanSupport(ENGINE_ID, {
    supportsQueryPlan: () => true,
    compare: MONGO_PLAN_COMPARE
  });
}
