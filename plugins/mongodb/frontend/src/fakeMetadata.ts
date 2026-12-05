// Test support: the metadata cache's `metadata.*` actions over a fixed tree, as `context.backend.invoke` answers them.

import type { MetadataNode, MetadataSnapshot } from "@queryeer/api/plugin/MetadataCache";

/** A sampled field: `presence` defaults to 100, `children` are its embedded fields. */
export type FakeField = { name: string; types: string[]; presence?: number; elementTypes?: string[]; children?: FakeField[]; dynamicKeys?: { keyCount: number; types: string[] } };
export type FakeCollection = { attributes?: Record<string, unknown>; fields?: FakeField[]; sampled?: number; indexes?: Array<{ name: string; key: string; unique?: boolean }> };
/** Databases by name, each with its collections by name. */
export type FakeTree = Record<string, Record<string, FakeCollection>>;

const node = (name: string, kind: string, attributes: Record<string, unknown>, children: MetadataNode[] = [], crawlable = false): MetadataNode => ({
  name,
  kind,
  attributes,
  children,
  crawlable
});

function fieldNode(field: FakeField): MetadataNode {
  const children = (field.children ?? []).map(fieldNode);
  if (field.dynamicKeys) {
    children.push(node("*", "dynamicKeys", { keyCount: field.dynamicKeys.keyCount, types: field.dynamicKeys.types }));
  }
  return node(field.name, "field", { types: field.types, presence: field.presence ?? 100, ...(field.elementTypes ? { elementTypes: field.elementTypes } : {}) }, children);
}

/** The nodes of a level of `tree`, as the MongoDB crawler stores them; undefined for a level that doesn't exist. */
export function levelNodes(tree: FakeTree, path: string[]): MetadataNode[] | undefined {
  if (path.length === 0) {
    return Object.entries(tree).map(([database, collections]) =>
      node(
        database,
        "database",
        {},
        Object.entries(collections).map(([name, collection]) => node(name, "collection", { type: "collection", ...collection.attributes }, [], true))
      )
    );
  }
  const collection = tree[path[0]]?.[path[1]];
  if (!collection) {
    return undefined;
  }
  const nodes = [node("fields", "fields", { sampled: collection.sampled ?? 3 }, (collection.fields ?? []).map(fieldNode))];
  if (collection.attributes?.type !== "view") {
    nodes.push(node("indexes", "indexes", {}, (collection.indexes ?? []).map((index) => node(index.name, "index", { key: index.key, unique: index.unique ?? false }))));
  }
  return nodes;
}

/** A stored snapshot of `nodes`, fresh. */
export function snapshotOf(connectionId: string, path: string[], nodes: MetadataNode[]): MetadataSnapshot {
  return {
    nodes,
    revision: 1,
    crawledAt: "2026-12-03T08:00:00Z",
    status: {
      connectionId,
      path,
      state: "fresh",
      lastCrawl: "succeeded",
      lastSuccessAt: "2026-12-03T08:00:00Z",
      lastAttemptAt: "2026-12-03T08:00:00Z",
      lastFailureAt: null,
      nextDueAt: null,
      consecutiveFailures: 0,
      usageScore: 1,
      nodeCount: nodes.length,
      truncated: false,
      revision: 1,
      lastError: null
    }
  };
}

/** `context.backend.invoke` over `tree`: `metadata.snapshot` and `metadata.refresh` answer with its levels, as if crawled; `metadata.usage` is taken. */
export function fakeBackendInvoke(tree: FakeTree): (action: string, payload?: unknown) => Promise<unknown> {
  return async (action, payload) => {
    const { connectionId, path = [] } = payload as { connectionId: string; path?: string[] };
    if (action === "metadata.usage") {
      return undefined;
    }
    if (action !== "metadata.snapshot" && action !== "metadata.refresh") {
      throw new Error(`Unexpected action ${action}`);
    }
    const nodes = levelNodes(tree, path);
    return nodes ? snapshotOf(connectionId, path, nodes) : undefined;
  };
}
