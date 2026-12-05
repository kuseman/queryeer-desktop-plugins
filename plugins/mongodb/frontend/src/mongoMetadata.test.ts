import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MetadataChangeEvent, MetadataSnapshot } from "@queryeer/api/plugin/MetadataCache";
import type { PluginContext } from "@queryeer/api/plugin/Plugin";
import { fakeBackendInvoke, snapshotOf, type FakeTree } from "./fakeMetadata.js";
import { clearMetadata, collectionsOf, databasesOf, fieldsOf, noteBrowsed, onMetadataChanged, refreshDatabases, subscribeMetadata, unlistedFieldsOf } from "./mongoMetadata.js";

let tree: FakeTree;
let invoke: ReturnType<typeof vi.fn>;
let notify: ReturnType<typeof vi.fn>;
let context: PluginContext;

beforeEach(() => {
  clearMetadata();
  tree = { shop: { orders: { fields: [{ name: "status", types: ["string"], presence: 40 }] } } };
  invoke = vi.fn((action: string, payload?: unknown) => fakeBackendInvoke(tree)(action, payload));
  notify = vi.fn();
  context = { backend: { invoke }, queryEngines: { invoke: async () => ({ orders: 7 }) }, notifications: { notify } } as unknown as PluginContext;
});

const withStatus = (snapshot: MetadataSnapshot, status: Partial<MetadataSnapshot["status"]>): MetadataSnapshot => ({ ...snapshot, status: { ...snapshot.status, ...status } });

/** What core answers for a level whose first crawl failed: no nodes, and the failure in the status. */
const neverCrawled = (path: string[], state: MetadataSnapshot["status"]["state"], lastError: string): MetadataSnapshot => ({
  ...withStatus(snapshotOf("c1", path, []), { state, lastCrawl: "failed", consecutiveFailures: 1, lastError, lastSuccessAt: null }),
  crawledAt: null
});

afterEach(() => {
  vi.useRealTimers();
});

/** Lets started loads finish. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

const change = (path: string[], nodesChanged = true): MetadataChangeEvent =>
  ({ connectionId: "c1", path, nodesChanged, revision: 2, status: snapshotOf("c1", path, []).status }) as MetadataChangeEvent;

describe("mongoMetadata", () => {
  it("reads a level from the cache silently, crawled if it never was, and its live counts", async () => {
    expect(databasesOf(context, "c1")).toEqual({ status: "loading" });
    await settle();
    expect(databasesOf(context, "c1")).toEqual({ status: "loaded", items: ["shop"] });
    expect(invoke).toHaveBeenCalledWith("metadata.snapshot", { connectionId: "c1", path: [], depth: 2, crawlIfMissing: true }, expect.objectContaining({ silent: true }));

    collectionsOf(context, "c1", "shop");
    await settle();
    expect(collectionsOf(context, "c1", "shop")).toEqual({ status: "loaded", items: [{ name: "orders", type: "collection", count: 7 }] });

    fieldsOf(context, "c1", "shop", "orders");
    await settle();
    expect(fieldsOf(context, "c1", "shop", "orders")).toEqual({ status: "loaded", items: [{ name: "status", types: ["string"], presence: 40, sampled: 3 }] });
  });

  it("reads again what a crawl changed, at or below the changed path", async () => {
    databasesOf(context, "c1");
    fieldsOf(context, "c1", "shop", "orders");
    await settle();
    const listener = vi.fn();
    const unsubscribe = subscribeMetadata(listener);

    tree = { shop: { orders: { fields: [{ name: "total", types: ["int"] }] } }, other: {} };
    onMetadataChanged(context, change(["shop", "orders"]));
    await settle();
    expect(fieldsOf(context, "c1", "shop", "orders")).toMatchObject({ items: [{ name: "total" }] });
    expect(databasesOf(context, "c1"), "the root didn't change").toEqual({ status: "loaded", items: ["shop"] });

    onMetadataChanged(context, change([], false));
    await settle();
    expect(databasesOf(context, "c1"), "a status change only").toEqual({ status: "loaded", items: ["shop"] });

    onMetadataChanged(context, change([]));
    await settle();
    expect(databasesOf(context, "c1")).toEqual({ status: "loaded", items: ["shop", "other"] });
    expect(listener).toHaveBeenCalled();
    // Rereads never crawl
    expect(invoke).toHaveBeenLastCalledWith("metadata.snapshot", expect.objectContaining({ crawlIfMissing: false }), expect.anything());
    unsubscribe();
  });

  it("shows why a first crawl failed, and refreshes asking to unlock the vault, without crawling twice", async () => {
    invoke.mockImplementation(async (_action: string, payload: { path: string[] }) => neverCrawled(payload.path, "failed", "Authentication failed"));
    databasesOf(context, "c1");
    await settle();
    expect(databasesOf(context, "c1")).toEqual({ status: "error", message: "Authentication failed" });

    // A status event of the failing level doesn't crawl it again
    invoke.mockClear();
    onMetadataChanged(context, change([], false));
    await settle();
    expect(invoke).not.toHaveBeenCalled();

    refreshDatabases(context, "c1");
    await settle();
    expect(databasesOf(context, "c1")).toEqual({ status: "error", message: "Authentication failed" });
    // Not silent: a locked vault asks to be unlocked. The snapshot read after it doesn't crawl a second time
    expect(invoke.mock.calls).toEqual([
      ["metadata.refresh", { connectionId: "c1", path: [], wait: true }, { timeoutMs: 75_000 }],
      ["metadata.snapshot", { connectionId: "c1", path: [], depth: 2, crawlIfMissing: false }, { silent: true, timeoutMs: 75_000 }]
    ]);

    invoke.mockImplementation((action: string, payload?: unknown) => fakeBackendInvoke(tree)(action, payload));
    refreshDatabases(context, "c1");
    await settle();
    expect(databasesOf(context, "c1")).toEqual({ status: "loaded", items: ["shop"] });
  });

  it("keeps what is shown when a refresh fails, and says so", async () => {
    databasesOf(context, "c1");
    await settle();
    invoke.mockImplementation(async (action: string, payload: { path: string[] }) =>
      action === "metadata.refresh" ? withStatus(snapshotOf("c1", payload.path, []), { state: "failed", lastCrawl: "failed", consecutiveFailures: 1, lastError: "Timed out after 60 s" }) : fakeBackendInvoke(tree)(action, payload));

    refreshDatabases(context, "c1");
    expect(databasesOf(context, "c1"), "no Loading… while it runs").toEqual({ status: "loaded", items: ["shop"] });
    await settle();
    expect(databasesOf(context, "c1")).toEqual({ status: "loaded", items: ["shop"] });
    expect(notify).toHaveBeenCalledWith(expect.objectContaining({ message: "Could not refresh: Timed out after 60 s" }));
  });

  it("judges a crawl by the level's own failures, not by the connection's state", async () => {
    // The root keeps failing, so the level is "unhealthy", but its own crawl succeeded
    invoke.mockImplementation(async (action: string, payload: { path: string[] }) => {
      const snapshot = (await fakeBackendInvoke(tree)(action, payload)) as ReturnType<typeof snapshotOf>;
      return withStatus(snapshot, { state: "unhealthy" });
    });
    fieldsOf(context, "c1", "shop", "orders");
    await settle();
    expect(fieldsOf(context, "c1", "shop", "orders")).toMatchObject({ status: "loaded", items: [{ name: "status" }] });

    // A paused connection whose explicit first crawl failed
    invoke.mockImplementation(async (_action: string, payload: { path: string[] }) => neverCrawled(payload.path, "paused", "Unauthorized"));
    databasesOf(context, "c1");
    await settle();
    expect(databasesOf(context, "c1")).toEqual({ status: "error", message: "Unauthorized" });
  });

  it("shows a failed sample as the fields' error", async () => {
    tree = { shop: { orders: {} } };
    invoke.mockImplementation(async (action: string, payload: { path: string[] }) => {
      const snapshot = (await fakeBackendInvoke(tree)(action, payload)) as ReturnType<typeof snapshotOf>;
      if (payload.path.length === 2) {
        snapshot.nodes[0] = { ...snapshot.nodes[0], attributes: { sampled: 0, error: "operation exceeded time limit" } };
      }
      return snapshot;
    });
    fieldsOf(context, "c1", "shop", "orders");
    await settle();
    expect(fieldsOf(context, "c1", "shop", "orders")).toEqual({ status: "error", message: "operation exceeded time limit" });
  });

  it("lists top-level fields without the keys counted as data", async () => {
    tree = { shop: { daily: { fields: [{ name: "_id", types: ["objectId"] }] } } };
    invoke.mockImplementation(async (action: string, payload: { path: string[] }) => {
      const snapshot = (await fakeBackendInvoke(tree)(action, payload)) as ReturnType<typeof snapshotOf>;
      if (payload.path.length === 2) {
        const fields = snapshot.nodes[0]!;
        const rest = { name: "*", kind: "dynamicKeys", attributes: { keyCount: 402, types: ["int"] }, children: [], crawlable: false };
        snapshot.nodes[0] = { ...fields, children: [...fields.children, rest] };
      }
      return snapshot;
    });
    fieldsOf(context, "c1", "shop", "daily");
    await settle();
    expect(fieldsOf(context, "c1", "shop", "daily")).toMatchObject({ status: "loaded", items: [{ name: "_id" }] });
    expect(unlistedFieldsOf(context, "c1", "shop", "daily")).toEqual({ keyCount: 402, atLeast: false, types: ["int"] });
    expect(unlistedFieldsOf(context, "c1", "shop", "orders"), "not loaded yet").toBeUndefined();
  });

  it("counts opening a collection in the explorer as using it, at most every 10 minutes", () => {
    vi.useFakeTimers();
    noteBrowsed(context, "c1", "shop", "orders");
    noteBrowsed(context, "c1", "shop", "orders");
    expect(invoke.mock.calls.filter(([action]) => action === "metadata.usage")).toEqual([
      ["metadata.usage", { connectionId: "c1", path: ["shop", "orders"] }, { silent: true }]
    ]);
    vi.advanceTimersByTime(10 * 60_000);
    noteBrowsed(context, "c1", "shop", "orders");
    expect(invoke.mock.calls.filter(([action]) => action === "metadata.usage")).toHaveLength(2);
  });

  it("tries again while Queryeer's backend is starting", async () => {
    vi.useFakeTimers();
    // As Queryeer rejects: its own copy of BackendNotReadyError, so only the code is shared
    invoke.mockRejectedValueOnce(Object.assign(new Error("Backend is not up and running yet."), { code: "BACKEND_NOT_READY" }));
    databasesOf(context, "c1");
    await vi.advanceTimersByTimeAsync(0);
    expect(databasesOf(context, "c1")).toEqual({ status: "loading" });

    await vi.advanceTimersByTimeAsync(2_000);
    expect(databasesOf(context, "c1")).toEqual({ status: "loaded", items: ["shop"] });
  });
});
