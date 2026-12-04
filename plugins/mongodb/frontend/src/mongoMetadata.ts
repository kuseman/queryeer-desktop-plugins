// The MongoDB metadata the views and completion show: databases, collections, sampled fields and indexes from the
// metadata cache Queryeer keeps for this plugin (0.26), document counts and value suggestions read live.

import type { PluginContext } from "@queryeer/api/plugin/Plugin";
import {
  METADATA_ACTIONS,
  METADATA_CRAWL_WAIT_MS,
  type MetadataChangeEvent,
  type MetadataNode,
  type MetadataSnapshot,
  type MetadataSnapshotPayload
} from "@queryeer/api/plugin/MetadataCache";
import type { CollectionInfo } from "./collectionGroups.js";
import { ACTION_COLLECTION_COUNTS, ACTION_VALUES, ENGINE_ID } from "./constants.js";

export type IndexInfo = { name: string; key: string; unique: boolean };
/**
 * A sampled field. Fields one level down in an embedded document have the full path as `name` and their parent's name
 * as `parent`. `elementTypes` are the types found inside sampled arrays. `presence` is the percentage of sampled
 * documents that have it, 0 meaning under 1%. `dynamicKeys` is set on a field whose embedded documents are keyed by data
 * (ids, dates): their keys aren't listed, only how many there were and their value types.
 */
export type FieldInfo = {
  name: string;
  types: string[];
  elementTypes?: string[];
  presence: number;
  sampled: number;
  parent?: string;
  dynamicKeys?: DynamicKeys;
};
/** Keys that are data (ids, dates), not fields: how many the sample had (`atLeast` when it stopped counting) and what they hold. */
export type DynamicKeys = { keyCount: number; atLeast: boolean; types: string[] };
/** A distinct value of a field, `type` being its `$type` name. */
export type ValueSuggestion = { type: string; text: string };
/** A field's values for suggestions; `sampled` is the sample size when they come from a random sample of a large collection. */
export type FieldValues = { values: ValueSuggestion[]; sampled?: number };

export type Loadable<T> = { status: "loading" } | { status: "loaded"; items: T[] } | { status: "error"; message: string };

/** The root's databases with their collections, per connection. */
const roots = new Map<string, Loadable<MetadataNode>>();
/** Level [database, collection]: its fields and indexes nodes. */
const levels = new Map<string, Loadable<MetadataNode>>();
/** Estimated document counts per database, read live: they change all the time, so the cache leaves them out. */
const counts = new Map<string, Record<string, number> | "loading" | "failed">();
/** Distinct values per field. Loaded with an empty list when the field has too many values for suggestions. Never cached on disk: they are data. */
const values = new Map<string, Loadable<FieldValues>>();
const listeners = new Set<() => void>();

const ROOT_DEPTH = 2; // databases and their collections
const COLLECTION_DEPTH = 3; // fields and indexes, fields, embedded fields
const FIELDS = "fields";
const INDEXES = "indexes";
const DYNAMIC_KEYS = "dynamicKeys";
/** Opening a collection's fields or indexes in the explorer counts as using it, at most this often. */
const BROWSE_USAGE_INTERVAL_MS = 10 * 60_000;
/** When a level was last reported as used by the explorer. */
const browsed = new Map<string, number>();
/** The backend may not run yet when a view first loads (Queryeer starting): try again for a while. */
const NOT_READY_RETRIES = 15;
const NOT_READY_DELAY_MS = 2_000;

const key = (...parts: string[]): string => parts.join("\u0000");

function notify(): void {
  listeners.forEach((listener) => listener());
}

/** Calls `listener` whenever metadata changes; returns the unsubscribe function. */
export function subscribeMetadata(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Forgets what was read, e.g. after connection settings changed. The cache itself starts over by the connection's fingerprint. */
export function clearMetadata(): void {
  roots.clear();
  levels.clear();
  counts.clear();
  values.clear();
  browsed.clear();
  notify();
}

/**
 * Reads again what changed: the shown levels at or below the changed path (`context.metadataCache.onChanged`). Only
 * when stored nodes changed: a level that failed to load is read again once a crawl stored something, never crawled
 * again on a mere status event (a failing crawl's own events would otherwise start it over and over).
 */
export function onMetadataChanged(context: PluginContext, event: MetadataChangeEvent): void {
  if (!event.nodesChanged) {
    return;
  }
  const under = (path: string[]) => event.path.every((name, i) => path[i] === name);
  if (event.path.length === 0) {
    // New collections may have appeared: read their counts again too
    for (const countKey of [...counts.keys()].filter((k) => k.startsWith(key(event.connectionId, "")))) {
      counts.delete(countKey);
    }
    if (roots.has(event.connectionId)) {
      void loadLevel(context, roots, event.connectionId, event.connectionId, [], "reread");
    }
  }
  for (const levelKey of levels.keys()) {
    const [connectionId, database, collection] = levelKey.split("\u0000");
    if (connectionId === event.connectionId && under([database, collection])) {
      void loadLevel(context, levels, levelKey, connectionId, [database, collection], "reread");
    }
  }
}

/** The connection's database names, loading them (silently) when not read yet. */
export function databasesOf(context: PluginContext, connectionId: string): Loadable<string> {
  const root = rootOf(context, connectionId);
  return root.status === "loaded" ? { status: "loaded", items: root.items.map((database) => database.name) } : root;
}

/** Crawls the connection's databases and collections now, asking to unlock the vault if needed: the ↻ buttons. */
export function refreshDatabases(context: PluginContext, connectionId: string): void {
  for (const countKey of [...counts.keys()].filter((k) => k.startsWith(key(connectionId, "")))) {
    counts.delete(countKey);
  }
  void loadLevel(context, roots, connectionId, connectionId, [], "refresh");
}

/**
 * A database's collections, loading them (silently) when not read yet, with their estimated document counts once those
 * are read. Shared by the explorer and the query bar so both show the same data and refresh together.
 */
export function collectionsOf(context: PluginContext, connectionId: string, database: string): Loadable<CollectionInfo> {
  const root = rootOf(context, connectionId);
  if (root.status !== "loaded") {
    return root;
  }
  const node = root.items.find((candidate) => candidate.name === database);
  if (node?.attributes.unauthorized === true) {
    return { status: "error", message: `Not authorized to list the collections of ${database}` };
  }
  if (typeof node?.attributes.error === "string") {
    return { status: "error", message: node.attributes.error };
  }
  const known = countsOf(context, connectionId, database);
  return { status: "loaded", items: (node?.children ?? []).map((collection) => collectionInfo(collection, known)) };
}

/** A collection's sampled fields, loading them (silently) when not read yet: the first read samples them. */
export function fieldsOf(context: PluginContext, connectionId: string, database: string, collection: string): Loadable<FieldInfo> {
  const level = levelOf(context, connectionId, database, collection);
  if (level.status !== "loaded") {
    return level;
  }
  const fields = level.items.find((node) => node.kind === FIELDS);
  // The sample failed (e.g. timed out on a large collection); the indexes were still read
  if (typeof fields?.attributes.error === "string") {
    return { status: "error", message: fields.attributes.error };
  }
  return { status: "loaded", items: fields ? fieldInfos(fields) : [] };
}

/** The top-level keys a collection's sample didn't list because its documents are keyed by data; undefined when it listed them all. */
export function unlistedFieldsOf(context: PluginContext, connectionId: string, database: string, collection: string): DynamicKeys | undefined {
  const level = levelOf(context, connectionId, database, collection);
  if (level.status !== "loaded") {
    return undefined;
  }
  const dynamic = level.items.find((node) => node.kind === FIELDS)?.children.find((node) => node.kind === DYNAMIC_KEYS);
  return dynamic ? dynamicKeysOf(dynamic) : undefined;
}

/**
 * The user opened a collection's fields or indexes in the explorer: that counts as using it, like running a query on
 * it, so a collection that is only browsed is kept fresh too. At most every 10 minutes per collection, so opening and
 * closing a folder doesn't make it hot.
 */
export function noteBrowsed(context: PluginContext, connectionId: string, database: string, collection: string): void {
  const levelKey = key(connectionId, database, collection);
  const now = Date.now();
  const last = browsed.get(levelKey);
  if (last !== undefined && now - last < BROWSE_USAGE_INTERVAL_MS) {
    return;
  }
  browsed.set(levelKey, now);
  context.backend.invoke(METADATA_ACTIONS.usage, { connectionId, path: [database, collection] }, { silent: true }).catch(() => undefined);
}

/** A collection's indexes, loading them (silently) when not read yet. None for a view. */
export function indexesOf(context: PluginContext, connectionId: string, database: string, collection: string): Loadable<IndexInfo> {
  const level = levelOf(context, connectionId, database, collection);
  if (level.status !== "loaded") {
    return level;
  }
  const indexes = level.items.find((node) => node.kind === INDEXES)?.children ?? [];
  return {
    status: "loaded",
    items: indexes.map((index) => ({ name: index.name, key: String(index.attributes.key ?? ""), unique: index.attributes.unique === true }))
  };
}

/** Samples a collection's fields and reads its indexes again now, e.g. from the query bar's ↻. */
export function refreshCollection(context: PluginContext, connectionId: string, database: string, collection: string): void {
  const valuesPrefix = key(connectionId, database, collection, "");
  for (const valueKey of [...values.keys()].filter((k) => k.startsWith(valuesPrefix))) {
    values.delete(valueKey);
  }
  void loadLevel(context, levels, key(connectionId, database, collection), connectionId, [database, collection], "refresh");
}

/**
 * A field's distinct values for suggestions, from memory or loaded (silently) when not read yet. Fields with more
 * values than the backend lists, or whose values take too long to collect, load as an empty list.
 */
export function valuesOf(context: PluginContext, connectionId: string, database: string, collection: string, field: string): FieldValues {
  const valueKey = key(connectionId, database, collection, field);
  const loadable = values.get(valueKey) ?? startOnce(valueKey, values, async () => {
    values.set(valueKey, { status: "loading" });
    try {
      const result = await context.queryEngines.invoke<Partial<FieldValues> | null>(
        { engineId: ENGINE_ID, action: ACTION_VALUES, payload: { connectionId, database, collection, field } },
        { silent: true }
      );
      values.set(valueKey, { status: "loaded", items: [{ values: result?.values ?? [], sampled: result?.sampled }] });
    } catch (error) {
      values.set(valueKey, { status: "error", message: message(error) });
    }
    notify();
  });
  return loadable.status === "loaded" && loadable.items.length > 0 ? loadable.items[0] : { values: [] };
}

function rootOf(context: PluginContext, connectionId: string): Loadable<MetadataNode> {
  return roots.get(connectionId) ?? startOnce(connectionId, roots, () => loadLevel(context, roots, connectionId, connectionId, [], "auto"));
}

function levelOf(context: PluginContext, connectionId: string, database: string, collection: string): Loadable<MetadataNode> {
  const levelKey = key(connectionId, database, collection);
  return levels.get(levelKey) ?? startOnce(levelKey, levels, () => loadLevel(context, levels, levelKey, connectionId, [database, collection], "auto"));
}

function countsOf(context: PluginContext, connectionId: string, database: string): Record<string, number> {
  const countKey = key(connectionId, database);
  const known = counts.get(countKey);
  if (known === undefined) {
    counts.set(countKey, "loading");
    void context.queryEngines
      .invoke<Record<string, number> | null>({ engineId: ENGINE_ID, action: ACTION_COLLECTION_COUNTS, payload: { connectionId, database } }, { silent: true })
      .then((result) => counts.set(countKey, result ?? {}))
      // Counts are a convenience: the collections are listed without them
      .catch(() => counts.set(countKey, "failed"))
      .finally(notify);
  }
  return typeof known === "object" ? known : {};
}

const pending = new Set<string>();

/** "loading", with the load started after the current render (a render must not change state that notifies listeners). */
function startOnce<T>(cacheKey: string, cache: Map<string, Loadable<T>>, start: () => Promise<void>): Loadable<T> {
  const pendingKey = `${cache === roots ? "r" : cache === levels ? "l" : "v"}${cacheKey}`;
  if (!pending.has(pendingKey)) {
    pending.add(pendingKey);
    queueMicrotask(() => {
      pending.delete(pendingKey);
      if (!cache.has(cacheKey)) {
        void start();
      }
    });
  }
  return { status: "loading" };
}

/**
 * Loads a level into `cache`:
 * - `auto`: what the cache has, crawled first if it never was (silently: a locked vault fails the load instead of asking);
 * - `refresh`: crawled now, asking to unlock the vault if needed. What is shown stays while it runs, and when it fails,
 *   with a notification;
 * - `reread`: what the cache has now, keeping what is shown meanwhile.
 */
async function loadLevel(
  context: PluginContext,
  cache: Map<string, Loadable<MetadataNode>>,
  cacheKey: string,
  connectionId: string,
  path: string[],
  mode: "auto" | "refresh" | "reread",
  attempt = 0
): Promise<void> {
  const shown = cache.get(cacheKey);
  const keepShown = mode !== "auto" && shown?.status === "loaded";
  if (!keepShown && mode !== "reread") {
    cache.set(cacheKey, { status: "loading" });
    notify();
  }
  const depth = path.length === 0 ? ROOT_DEPTH : COLLECTION_DEPTH;
  try {
    let refreshFailure: string | undefined;
    if (mode === "refresh") {
      // The refresh answers with the level alone; its nodes are read below at the depth shown, without crawling again
      const refreshed = await context.backend.invoke<MetadataSnapshot | undefined>(
        METADATA_ACTIONS.refresh,
        { connectionId, path, wait: true },
        { timeoutMs: METADATA_CRAWL_WAIT_MS }
      );
      refreshFailure = failure(refreshed);
    }
    const payload: MetadataSnapshotPayload = { connectionId, path, depth, crawlIfMissing: mode === "auto" };
    const snapshot = await context.backend.invoke<MetadataSnapshot | undefined>(METADATA_ACTIONS.snapshot, payload, {
      silent: true,
      timeoutMs: METADATA_CRAWL_WAIT_MS
    });
    const neverCrawled = !snapshot || snapshot.crawledAt === null;
    if (refreshFailure !== undefined && !neverCrawled) {
      // The stored nodes are still good: keep showing them, and say the refresh failed
      cache.set(cacheKey, { status: "loaded", items: snapshot.nodes });
      context.notifications.notify({ title: "MongoDB", message: `Could not refresh: ${refreshFailure}`, severity: "warning" });
    } else if (neverCrawled && (refreshFailure !== undefined || failure(snapshot) !== undefined)) {
      cache.set(cacheKey, { status: "error", message: refreshFailure ?? failure(snapshot)! });
    } else if (!snapshot && mode === "reread") {
      // Cleared or reset since: crawl it again
      await loadLevel(context, cache, cacheKey, connectionId, path, "auto");
      return;
    } else {
      cache.set(cacheKey, { status: "loaded", items: snapshot?.nodes ?? [] });
    }
  } catch (error) {
    if (isBackendNotReady(error) && attempt < NOT_READY_RETRIES) {
      setTimeout(() => void loadLevel(context, cache, cacheKey, connectionId, path, mode, attempt + 1), NOT_READY_DELAY_MS);
      return;
    }
    if (keepShown || (mode === "reread" && cache.get(cacheKey)?.status === "loaded")) {
      if (mode === "refresh") {
        context.notifications.notify({ title: "MongoDB", message: `Could not refresh: ${message(error)}`, severity: "warning" });
      }
      return; // Keep what is shown
    }
    cache.set(cacheKey, { status: "error", message: message(error) });
  }
  notify();
}

/**
 * Why the level's last crawl failed, or undefined when it didn't. By the level's own failure count, not its state: a
 * paused connection or a failing root (unhealthy) outranks a level's failure, or its success, in the state.
 */
function failure(snapshot: MetadataSnapshot | undefined): string | undefined {
  if (!snapshot) {
    return undefined;
  }
  if (snapshot.status.consecutiveFailures > 0) {
    return snapshot.status.lastError ?? "The crawl failed";
  }
  // A locked vault isn't counted as a failure: the crawl runs again once it is unlocked
  return snapshot.status.state === "vaultLocked" ? "The vault is locked" : undefined;
}

function isBackendNotReady(error: unknown): boolean {
  // Queryeer's BackendNotReadyError; its class isn't shared with the plugin's bundle, so the message tells
  return error instanceof Error && error.message.startsWith("Backend is not up and running yet");
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function collectionInfo(node: MetadataNode, known: Record<string, number>): CollectionInfo {
  const { attributes } = node;
  const text = (name: string) => (typeof attributes[name] === "string" ? (attributes[name] as string) : undefined);
  const info: CollectionInfo = { name: node.name, type: text("type") ?? "collection", count: known[node.name] ?? null };
  for (const name of ["viewOn", "pipeline", "timeField", "metaField", "granularity", "validator", "validationLevel", "validationAction"] as const) {
    const value = text(name);
    if (value !== undefined) {
      info[name] = value;
    }
  }
  return info;
}

/** The fields node's fields as the views list them: top-level fields, each followed by its embedded fields. */
export function fieldInfos(fields: MetadataNode): FieldInfo[] {
  const sampled = Number(fields.attributes.sampled ?? 0);
  const result: FieldInfo[] = [];
  for (const field of fields.children) {
    // Top-level keys keyed by data: counted, not fields (unlistedFieldsOf)
    if (field.kind !== "field") {
      continue;
    }
    const dynamic = field.children.find((child) => child.kind === DYNAMIC_KEYS);
    result.push({
      ...fieldInfo(field.name, field, sampled),
      ...(dynamic ? { dynamicKeys: dynamicKeysOf(dynamic) } : {})
    });
    for (const child of field.children) {
      if (child.kind === "field") {
        result.push({ ...fieldInfo(`${field.name}.${child.name}`, child, sampled), parent: field.name });
      }
    }
  }
  return result;
}

function dynamicKeysOf(node: MetadataNode): DynamicKeys {
  return { keyCount: Number(node.attributes.keyCount ?? 0), atLeast: node.attributes.keyCountIsLowerBound === true, types: strings(node.attributes.types) };
}

function fieldInfo(name: string, node: MetadataNode, sampled: number): FieldInfo {
  const elementTypes = strings(node.attributes.elementTypes);
  return {
    name,
    types: strings(node.attributes.types),
    ...(elementTypes.length > 0 ? { elementTypes } : {}),
    presence: Number(node.attributes.presence ?? 100),
    sampled
  };
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}
