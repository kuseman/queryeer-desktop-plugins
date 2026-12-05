// The server overview: a live dashboard of a connection's vital signs, drawn by Queryeer's core.timeseries (0.26).
// The backend's overview.sample reads serverStatus (and replSetGetStatus, currentOp) once per poll; Queryeer turns the
// totals into rates.

import type { Disposable } from "@queryeer/api/editor/EditorApi";
import type { PluginContext } from "@queryeer/api/plugin/Plugin";
import type { DashboardDefinition, MetricDefinition, PanelDefinition, TimeSeriesSample } from "@queryeer/api/plugin/TimeSeries";
import { connectionLabel, parseConnections } from "./connections.js";
import { CONNECTIONS_SETTING_ID, MIME_TYPE } from "./constants.js";

export const OVERVIEW_KIND = "overview";
export const ACTION_OVERVIEW_INFO = "overview.info";
export const ACTION_OVERVIEW_SAMPLE = "overview.sample";
const INTERVAL_MS = 5000;
/** A sample is several commands; the dashboard aborts it after 3 intervals anyway. */
const SAMPLE_TIMEOUT_MS = 3 * INTERVAL_MS;

/** What the server is: the dashboard leaves out what it can't show. */
export type OverviewInfo = { replicaSet: boolean; mongos: boolean; wiredTiger: boolean; version: string | null };

const OPERATIONS = ["insert", "query", "update", "delete", "getmore", "command"];

/** The overview's metrics and panels for a server like `info`. */
export function overviewLayout(info: OverviewInfo): Pick<DashboardDefinition, "metrics" | "panels"> {
  const metrics: MetricDefinition[] = [
    ...OPERATIONS.map((op): MetricDefinition => ({ id: `ops.${op}`, label: op, kind: "counter", unit: "ops" })),
    { id: "latency.reads", label: "reads", kind: "ratio", unit: "us" },
    { id: "latency.writes", label: "writes", kind: "ratio", unit: "us" },
    { id: "latency.commands", label: "commands", kind: "ratio", unit: "us" },
    { id: "connections.current", label: "current", kind: "gauge", unit: "count" },
    { id: "connections.available", label: "available", kind: "gauge", unit: "count" },
    { id: "connections.used", label: "used", kind: "gauge", unit: "percent" },
    { id: "network.in", label: "in", kind: "counter", unit: "bytes" },
    { id: "network.out", label: "out", kind: "counter", unit: "bytes" },
    { id: "queue.readers", label: "readers", kind: "gauge", unit: "count" },
    { id: "queue.writers", label: "writers", kind: "gauge", unit: "count" },
    { id: "docs.scanned", label: "scanned", kind: "counter", unit: "count" },
    { id: "docs.returned", label: "returned", kind: "counter", unit: "count" }
  ];
  const panels: PanelDefinition[] = [
    { kind: "stat", title: "Connections", metric: "connections.current" },
    { kind: "stat", title: "Queued readers", metric: "queue.readers", thresholds: { warning: 10, critical: 50 } },
    { kind: "stat", title: "Queued writers", metric: "queue.writers", thresholds: { warning: 10, critical: 50 } },
    { kind: "dial", title: "Connections used", metric: "connections.used", max: 100, thresholds: { warning: 80, critical: 95 } },
    { kind: "line", title: "Operations/s", metrics: OPERATIONS.map((op) => `ops.${op}`), stacked: true },
    { kind: "line", title: "Average latency", metrics: ["latency.reads", "latency.writes", "latency.commands"] },
    { kind: "line", title: "Connections", metrics: ["connections.current", "connections.available"] },
    { kind: "line", title: "Network", metrics: ["network.in", "network.out"] },
    { kind: "line", title: "Queues", metrics: ["queue.readers", "queue.writers"] },
    { kind: "line", title: "Documents scanned vs returned", metrics: ["docs.scanned", "docs.returned"] }
  ];
  if (info.wiredTiger) {
    metrics.push(
      { id: "cache.used", label: "in cache", kind: "gauge", unit: "bytes" },
      { id: "cache.dirty", label: "dirty", kind: "gauge", unit: "bytes" },
      { id: "cache.max", label: "configured max", kind: "gauge", unit: "bytes" },
      { id: "cache.fill", label: "fill", kind: "gauge", unit: "percent" }
    );
    // WiredTiger starts evicting at 80% full by default, and makes application threads help at 95%
    panels.splice(4, 0, { kind: "dial", title: "WiredTiger cache fill", metric: "cache.fill", max: 100, thresholds: { warning: 80, critical: 95 } });
    panels.push({ kind: "line", title: "WiredTiger cache", metrics: ["cache.used", "cache.dirty", "cache.max"] });
  }
  if (info.replicaSet) {
    metrics.push({ id: "repl.lag", label: "lag", kind: "gauge", unit: "s" });
    panels.push({ kind: "line", title: "Replication lag by member", metrics: ["repl.lag"] });
  }
  panels.push({ kind: "table", title: "Slowest current operations", table: "slowest", maxRows: 10 });
  return { metrics, panels };
}

/** `part` as a percentage of `whole`, or null when either isn't there. */
function percent(part: unknown, whole: unknown): number | null {
  return typeof part === "number" && typeof whole === "number" && whole > 0 ? (part / whole) * 100 : null;
}

/** Adds the percentages the dials show: connections in use of all the server allows, and the cache's fill. */
export function withPercentages(sample: TimeSeriesSample): TimeSeriesSample {
  const values = sample.values;
  const current = values["connections.current"];
  const available = values["connections.available"];
  return {
    ...sample,
    values: {
      ...values,
      "connections.used": percent(current, typeof current === "number" && typeof available === "number" ? current + available : null),
      "cache.fill": percent(values["cache.used"], values["cache.max"])
    }
  };
}

/** The connection's name as the explorer shows it, or its id when it is gone from the settings. */
function connectionTitle(context: PluginContext, connectionId: string): string {
  const connection = parseConnections(context.settings.getValue(CONNECTIONS_SETTING_ID)).find((c) => c.connectionId === connectionId);
  return connection ? connectionLabel(connection) : connectionId;
}

/** Registers the overview's factory: `openOverview` opens one per connection. */
export function registerOverviewDashboard(context: PluginContext): Disposable {
  return context.timeseries.registerDashboard(OVERVIEW_KIND, async (params) => {
    const connectionId = typeof params.connectionId === "string" ? params.connectionId : "";
    if (!connectionId) {
      throw new Error("The overview needs a connection");
    }
    // Run when the user opens or starts it, so it may ask to unlock the vault; the samples in the background don't
    const info = await context.backend.invoke<OverviewInfo>(ACTION_OVERVIEW_INFO, { connectionId }, { timeoutMs: SAMPLE_TIMEOUT_MS });
    return {
      title: `MongoDB: ${connectionTitle(context, connectionId)} (Overview)`,
      // The tab takes the icon and colour of .mongo files
      mimeType: MIME_TYPE,
      intervalMs: INTERVAL_MS,
      ...overviewLayout(info),
      sample: async (signal) =>
        withPercentages(await context.backend.invoke<TimeSeriesSample>(ACTION_OVERVIEW_SAMPLE, { connectionId }, { signal, silent: true, timeoutMs: SAMPLE_TIMEOUT_MS }))
    };
  });
}

/** Opens (or focuses) the overview of a connection. */
export function openOverview(context: PluginContext, connectionId: string): Promise<void> {
  return context.timeseries.openDashboard(OVERVIEW_KIND, { connectionId });
}
