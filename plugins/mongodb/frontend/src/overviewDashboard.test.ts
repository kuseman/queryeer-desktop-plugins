import type { PluginContext } from "@queryeer/api/plugin/Plugin";
import type { DashboardFactory } from "@queryeer/api/plugin/TimeSeries";
import { describe, expect, it, vi } from "vitest";
import { MIME_TYPE } from "./constants.js";
import { ACTION_OVERVIEW_INFO, ACTION_OVERVIEW_SAMPLE, OVERVIEW_KIND, openOverview, overviewLayout, registerOverviewDashboard, withPercentages } from "./overviewDashboard.js";

const standalone = { replicaSet: false, mongos: false, wiredTiger: true, version: "8.0.4" };

describe("overviewLayout", () => {
  it("leaves out the replication lag outside a replica set, and the cache without WiredTiger", () => {
    const titles = (info: typeof standalone) => overviewLayout(info).panels.map((panel) => panel.title);

    expect(titles(standalone)).toContain("WiredTiger cache");
    expect(titles(standalone)).toContain("WiredTiger cache fill");
    expect(titles({ ...standalone, wiredTiger: false })).not.toContain("WiredTiger cache fill");
    expect(titles(standalone)).not.toContain("Replication lag by member");
    expect(titles({ ...standalone, replicaSet: true })).toContain("Replication lag by member");
    expect(titles({ ...standalone, wiredTiger: false })).not.toContain("WiredTiger cache");
  });

  it("names only metrics it defines", () => {
    for (const info of [standalone, { ...standalone, replicaSet: true }, { ...standalone, wiredTiger: false, mongos: true }]) {
      const { metrics, panels } = overviewLayout(info);
      const ids = new Set(metrics.map((metric) => metric.id));
      for (const panel of panels) {
        const named = panel.kind === "line" ? panel.metrics : panel.kind === "stat" || panel.kind === "dial" ? [panel.metric] : [];
        expect(named.filter((id) => !ids.has(id))).toEqual([]);
      }
    }
  });
});

describe("withPercentages", () => {
  it("adds the connections in use and the cache's fill, or null when they can't be told", () => {
    const sample = withPercentages({ time: 1, values: { "connections.current": 20, "connections.available": 80, "cache.used": 3, "cache.max": 4 } });
    expect(sample.values["connections.used"]).toBe(20);
    expect(sample.values["cache.fill"]).toBe(75);

    const without = withPercentages({ time: 1, values: { "connections.current": 20, "cache.used": 3, "cache.max": 0 } });
    expect(without.values["connections.used"]).toBeNull();
    expect(without.values["cache.fill"]).toBeNull();
  });
});

describe("registerOverviewDashboard", () => {
  function contextWith(invoke: (action: string, payload: unknown, options?: unknown) => Promise<unknown>) {
    let factory: DashboardFactory | undefined;
    const context = {
      backend: { invoke: vi.fn(invoke) },
      settings: { getValue: () => [{ connectionId: "c1", title: "shop-prod", hosts: "db1:27017", enabled: true }] },
      timeseries: {
        registerDashboard: vi.fn((_kind: string, f: DashboardFactory) => {
          factory = f;
          return { dispose: () => undefined };
        }),
        openDashboard: vi.fn(async () => undefined)
      }
    } as unknown as PluginContext;
    return { context, factory: () => factory! };
  }

  it("makes the dashboard from what the server is, and samples the connection with the abort signal", async () => {
    const { context, factory } = contextWith(async (action) => (action === ACTION_OVERVIEW_INFO ? standalone : { time: 1, values: {} }));
    registerOverviewDashboard(context);

    const definition = await factory()({ connectionId: "c1" });
    expect(definition.title).toBe("MongoDB: shop-prod (Overview)");
    expect(definition.mimeType).toBe(MIME_TYPE);
    expect(context.backend.invoke).toHaveBeenCalledWith(ACTION_OVERVIEW_INFO, { connectionId: "c1" }, expect.not.objectContaining({ silent: true }));

    const signal = new AbortController().signal;
    await definition.sample(signal);
    expect(context.backend.invoke).toHaveBeenCalledWith(ACTION_OVERVIEW_SAMPLE, { connectionId: "c1" }, expect.objectContaining({ signal, silent: true }));
  });

  it("refuses to make one without a connection", async () => {
    const { context, factory } = contextWith(async () => standalone);
    registerOverviewDashboard(context);

    await expect(Promise.resolve(factory()({}))).rejects.toThrow("needs a connection");
  });

  it("opens one per connection", async () => {
    const { context } = contextWith(async () => standalone);
    await openOverview(context, "c1");
    expect(context.timeseries.openDashboard).toHaveBeenCalledWith(OVERVIEW_KIND, { connectionId: "c1" });
  });
});
