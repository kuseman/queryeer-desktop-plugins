import { useCallback, useEffect, useState } from "react";
import type { PluginContext } from "@queryeer/api/plugin/Plugin";
import {
  badgeFor,
  describeEntry,
  groupCollections,
  validationBadge,
  type CollectionEntry,
  type CollectionGroups,
  type CollectionInfo
} from "./collectionGroups.js";
import { QUERY_BAR_STATE_KEY } from "./constants.js";
import {
  collectionsOf,
  fieldsOf,
  indexesOf,
  noteBrowsed,
  refreshCollection,
  refreshDatabases,
  subscribeMetadata,
  unlistedFieldsOf,
  type FieldInfo,
  type Loadable
} from "./mongoMetadata.js";
import { commandFor, initialState, textFor, type StoredBar } from "./queryBarModel.js";
import {
  COLLECTION_ACTIONS,
  collectionCommand,
  commandText,
  databaseStatsCommand,
  distinctCommand,
  distinctTitle,
  queryTitle,
  slowQueriesCommand,
  tabTitle,
  validatorCommand,
  type CollectionAction
} from "./queries.js";
import { isReuseClick, reuseModifierLabel, runGeneratedQuery } from "./queryFiles.js";

/** The sampled types for display, an array as `array of int` when its elements were sampled. */
export function describeTypes(field: Pick<FieldInfo, "types" | "elementTypes">): string {
  const elements = field.elementTypes?.length ? ` of ${field.elementTypes.join(" | ")}` : "";
  return field.types.map((type) => (type === "array" ? `array${elements}` : type)).join(" | ");
}

type ClickEvent = { ctrlKey: boolean; metaKey: boolean };

/**
 * Expanded tree nodes per connection. This store outlives the view, which unmounts whenever a non-MongoDB tab is active,
 * so the tree looks the same when you come back. Like JDBC's navigation store, it is kept in memory and not across restarts.
 */
const expandedByConnection = new Map<string, Set<string>>();

const key = (...parts: string[]): string => parts.join("\u0000");

const FOLDERS: ReadonlyArray<{ id: keyof CollectionGroups; label: string; title: string }> = [
  { id: "collections", label: "Collections", title: "Collections, time-series collections and GridFS buckets" },
  { id: "views", label: "Views", title: "Read-only views defined by an aggregation pipeline" },
  { id: "system", label: "System", title: "system.* collections, e.g. system.profile (the slow-query log when profiling is on)" }
];

/** Compact count: 950, 12.3k, 4.1M. */
export function formatCount(count: number | null): string {
  if (count === null) {
    return "";
  }
  if (count < 1000) {
    return String(count);
  }
  if (count < 1_000_000) {
    return `${(count / 1000).toFixed(count < 10_000 ? 1 : 0)}k`;
  }
  return `${(count / 1_000_000).toFixed(count < 10_000_000 ? 1 : 0)}M`;
}

/** "87%" when a field is missing from some sampled documents, "" when it is in all of them. */
export function formatPresence(field: Pick<FieldInfo, "presence">): string {
  if (field.presence >= 100) {
    return "";
  }
  return field.presence <= 0 ? "<1%" : `${field.presence}%`;
}

/**
 * database → Collections / Views / System → collection → Fields / Indexes, from the metadata cache Queryeer keeps fresh,
 * like JDBC's tree. A level is crawled the first time it is expanded. Collection and field actions open a new .mongo tab
 * with the generated command and run it; Ctrl/⌘+click reuses the current tab.
 */
export function MongoExplorer({ context, connectionId, databases }: {
  context: PluginContext;
  connectionId: string;
  databases: string[];
}): JSX.Element {
  const [, setVersion] = useState(0);
  const rerender = useCallback(() => setVersion((v) => v + 1), []);
  const [menuFor, setMenuFor] = useState<string | undefined>(undefined);

  useEffect(() => subscribeMetadata(rerender), [rerender]);

  useEffect(() => {
    setMenuFor(undefined);
  }, [connectionId]);

  let expanded = expandedByConnection.get(connectionId);
  if (!expanded) {
    expanded = new Set();
    expandedByConnection.set(connectionId, expanded);
  }
  const expandedNodes = expanded;

  // What an expanded node shows is read as it renders: collectionsOf, fieldsOf and indexesOf load what isn't read yet
  const toggle = (nodeKey: string): void => {
    if (expandedNodes.has(nodeKey)) {
      expandedNodes.delete(nodeKey);
    } else {
      expandedNodes.add(nodeKey);
      // Opening a database the first time also opens its Collections folder, the usual next step
      const [kind, database, collection] = nodeKey.split("\u0000");
      // Looking at a collection's fields or indexes is using it: Queryeer keeps it fresh
      if ((kind === "fields" || kind === "indexes") && collection !== undefined) {
        noteBrowsed(context, connectionId, database, collection);
      }
      const collectionsFolder = key("folder", database, "collections");
      if (kind === "db" && !expandedNodes.has(key("seen", database))) {
        expandedNodes.add(key("seen", database));
        expandedNodes.add(collectionsFolder);
      }
    }
    rerender();
  };

  const runQuery = (database: string, title: string, command: Record<string, unknown>, event: ClickEvent, editorState?: Record<string, unknown>): void => {
    setMenuFor(undefined);
    void runGeneratedQuery(context, {
      title,
      text: commandText(command),
      connectionId,
      database,
      execute: true,
      reuseActiveTab: isReuseClick(event),
      editorState
    });
  };
  const runCollectionAction = (database: string, collection: string, action: CollectionAction, event: ClickEvent): void => {
    if (action === "browse") {
      // Browse is the query bar's starting point: record it so the bar owns the new tab from the start
      const state = initialState(collection);
      const stored: StoredBar = { state, written: textFor(state) };
      runQuery(database, queryTitle(collection, action), commandFor(state), event, { [QUERY_BAR_STATE_KEY]: stored });
      return;
    }
    runQuery(database, queryTitle(collection, action), collectionCommand(action, collection), event);
  };
  const runSlowQueries = (database: string, event: ClickEvent): void =>
    runQuery(database, tabTitle(database, "Slowest queries"), slowQueriesCommand(), event);
  const slowQueriesTitle = "The 50 slowest operations recorded by the profiler (system.profile only holds recent ones)";

  const reuseHint = `${reuseModifierLabel()}+click: run in the current MongoDB tab instead`;

  if (databases.length === 0) {
    return <div className="qmongo-muted qmongo-tree-empty">No databases listed. Use ↻ above to refresh.</div>;
  }

  const toggleButton = (nodeKey: string, open: boolean, label: string): JSX.Element => (
    <button type="button" className="qmongo-tree-toggle" aria-label={`${open ? "Collapse" : "Expand"} ${label}`} onClick={() => toggle(nodeKey)}>
      {open ? "▾" : "▸"}
    </button>
  );

  const renderField = (database: string, collection: string, field: FieldInfo, label: string, children: FieldInfo[]): JSX.Element => {
    const fieldKey = key("field", database, collection, field.name);
    const childrenKey = key("field-children", database, collection, field.name);
    const expandable = children.length > 0 || field.dynamicKeys !== undefined;
    const open = expandable && expandedNodes.has(childrenKey);
    const presence = formatPresence(field);
    return (
      <div key={field.name} role={expandable ? "treeitem" : undefined} aria-expanded={expandable ? open : undefined}>
        <div className={`qmongo-tree-row${expandable ? "" : " qmongo-tree-leaf-row"}`}
          title={`${field.name}: ${describeTypes(field)}${presence ? ` (in ${presence} of ${field.sampled} sampled documents)` : ""}`}>
          {expandable && toggleButton(childrenKey, open, field.name)}
          <span className="qmongo-tree-label">{label}</span>
          <span className="qmongo-tree-type">{describeTypes(field)}</span>
          {presence && <span className="qmongo-tree-count">{presence}</span>}
          <button type="button" className="qmongo-tree-action" title="Actions" aria-expanded={menuFor === fieldKey}
            onClick={() => setMenuFor(menuFor === fieldKey ? undefined : fieldKey)}>⋯</button>
        </div>
        {menuFor === fieldKey && (
          <div className="qmongo-tree-menu" role="menu">
            <button type="button" role="menuitem" className="qmongo-tree-menu-item" title={`Distinct values of ${field.name}\n${reuseHint}`}
              onClick={(e) => runQuery(database, distinctTitle(collection, field.name), distinctCommand(collection, field.name), e)}>
              Distinct values
            </button>
          </div>
        )}
        {open && (
          <div className="qmongo-tree-children" role="group">
            {children.map((child) => renderField(database, collection, child, child.name.slice(field.name.length + 1), []))}
            {field.dynamicKeys && (
              <div className="qmongo-tree-row qmongo-tree-leaf-row"
                title={`The keys of ${field.name} look like data (ids or dates), so they aren't listed: only how many the sample had and what they hold`}>
                <span className="qmongo-tree-label qmongo-muted">
                  {field.dynamicKeys.atLeast ? "over " : ""}{field.dynamicKeys.keyCount.toLocaleString("en-US")} keys
                </span>
                <span className="qmongo-tree-type">{field.dynamicKeys.types.join(" | ")}</span>
              </div>
            )}
          </div>
        )}
      </div>
    );
  };

  const renderFields = (database: string, collection: string): JSX.Element => {
    const fieldsKey = key("fields", database, collection);
    const open = expandedNodes.has(fieldsKey);
    const fields = open ? fieldsOf(context, connectionId, database, collection) : undefined;
    const unlisted = fields?.status === "loaded" ? unlistedFieldsOf(context, connectionId, database, collection) : undefined;
    return (
      <div role="treeitem" aria-expanded={open}>
        <div className="qmongo-tree-row">
          {toggleButton(fieldsKey, open, "fields")}
          <span className="qmongo-tree-label qmongo-tree-folder"
            title="Inferred from a random sample of up to 1,000 documents, kept fresh by Queryeer while the collection is in use">Fields</span>
          {open && <button type="button" className="qmongo-tree-action" title="Sample again" onClick={() => refreshCollection(context, connectionId, database, collection)}>↻</button>}
        </div>
        {open && (
          <div className="qmongo-tree-children" role="group">
            {renderStatus(fields, "No fields in the sample")}
            {fields?.status === "loaded" && fields.items.filter((field) => field.parent === undefined)
              .map((field) => renderField(database, collection, field, field.name, fields.items.filter((child) => child.parent === field.name)))}
            {unlisted && (
              <div className="qmongo-tree-row qmongo-tree-leaf-row"
                title="These documents are keyed by data (ids or dates), so only their most common keys are listed: the others are counted">
                <span className="qmongo-tree-label qmongo-muted">
                  {unlisted.atLeast ? "over " : ""}{unlisted.keyCount.toLocaleString("en-US")} more keys
                </span>
                <span className="qmongo-tree-type">{unlisted.types.join(" | ")}</span>
              </div>
            )}
          </div>
        )}
      </div>
    );
  };

  const renderIndexes = (database: string, collection: string): JSX.Element => {
    const indexesKey = key("indexes", database, collection);
    const open = expandedNodes.has(indexesKey);
    const indexes = open ? indexesOf(context, connectionId, database, collection) : undefined;
    return (
      <div role="treeitem" aria-expanded={open}>
        <div className="qmongo-tree-row">
          {toggleButton(indexesKey, open, "indexes")}
          <span className="qmongo-tree-label qmongo-tree-folder">Indexes</span>
          {open && <button type="button" className="qmongo-tree-action" title="Refresh indexes and fields" onClick={() => refreshCollection(context, connectionId, database, collection)}>↻</button>}
        </div>
        {open && (
          <div className="qmongo-tree-children" role="group">
            {renderStatus(indexes, "No indexes")}
            {indexes?.status === "loaded" && indexes.items.map((index) => (
              <div key={index.name} className="qmongo-tree-row qmongo-tree-leaf-row" title={index.key}>
                <span className="qmongo-tree-label">{index.name}</span>
                {index.unique && <span className="qmongo-tree-badge">unique</span>}
              </div>
            ))}
          </div>
        )}
      </div>
    );
  };

  const renderValidator = (database: string, collection: string, info: CollectionInfo): JSX.Element => {
    const badge = validationBadge(info);
    const enforcement = `Level ${info.validationLevel ?? "strict"}, action ${info.validationAction ?? "error"}`;
    return (
      <div className="qmongo-tree-row qmongo-tree-leaf-row">
        <button type="button" className="qmongo-tree-label qmongo-tree-link qmongo-tree-folder"
          title={`${enforcement}\n${formatJsonForTooltip(info.validator ?? "")}\n\nShow the collection definition in a new tab\n${reuseHint}`}
          onClick={(e) => runQuery(database, tabTitle(collection, "Validator"), validatorCommand(collection), e)}>
          Validator
          {badge && <span className="qmongo-tree-badge">{badge}</span>}
        </button>
      </div>
    );
  };

  const renderCollection = (database: string, entry: CollectionEntry): JSX.Element => {
    const { name, label, info } = entry;
    const isView = info.type === "view";
    const badge = badgeFor(entry);
    const description = describeEntry(entry);
    const collKey = key("coll", database, name);
    const collOpen = expandedNodes.has(collKey);
    return (
      <div key={name} role="treeitem" aria-expanded={collOpen}>
        <div className="qmongo-tree-row">
          {toggleButton(collKey, collOpen, label)}
          <button type="button" className="qmongo-tree-label qmongo-tree-link"
            title={`${description ? `${description}\n` : ""}Browse ${name} in a new tab\n${reuseHint}`}
            onClick={(e) => runCollectionAction(database, name, "browse", e)}>
            {label}
            {badge && <span className="qmongo-tree-badge">{badge}</span>}
          </button>
          <span className="qmongo-tree-count" title={info.count === null ? undefined : `${info.count.toLocaleString()} documents (estimate)`}>
            {formatCount(info.count)}
          </span>
          <button type="button" className="qmongo-tree-action" title="Actions" aria-expanded={menuFor === collKey}
            onClick={() => setMenuFor(menuFor === collKey ? undefined : collKey)}>⋯</button>
        </div>

        {menuFor === collKey && (
          <div className="qmongo-tree-menu" role="menu">
            {COLLECTION_ACTIONS.filter((a) => !(isView && a.id === "indexes")).map((action) => (
              <button key={action.id} type="button" role="menuitem" className="qmongo-tree-menu-item" title={`${action.title}\n${reuseHint}`}
                onClick={(e) => runCollectionAction(database, name, action.id, e)}>
                {action.label}
              </button>
            ))}
            {name === "system.profile" && (
              <button type="button" role="menuitem" className="qmongo-tree-menu-item" title={`${slowQueriesTitle}\n${reuseHint}`}
                onClick={(e) => runSlowQueries(database, e)}>
                Slowest queries
              </button>
            )}
          </div>
        )}

        {collOpen && (
          <div className="qmongo-tree-children" role="group">
            {renderFields(database, name)}
            {!isView && renderIndexes(database, name)}
            {info.validator && renderValidator(database, name, info)}
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="qmongo-tree" role="tree" aria-label="MongoDB databases">
      {databases.map((database) => {
        const dbKey = key("db", database);
        const dbOpen = expandedNodes.has(dbKey);
        const collections = dbOpen || menuFor === dbKey ? collectionsOf(context, connectionId, database) : undefined;
        const groups = collections?.status === "loaded" ? groupCollections(collections.items) : undefined;
        return (
          <div key={database} role="treeitem" aria-expanded={dbOpen}>
            <div className="qmongo-tree-row">
              {toggleButton(dbKey, dbOpen, database)}
              <span className="qmongo-tree-label qmongo-tree-db" title={database}>{database}</span>
              {dbOpen && <button type="button" className="qmongo-tree-action" title="Refresh databases and collections" onClick={() => refreshDatabases(context, connectionId)}>↻</button>}
              <button type="button" className="qmongo-tree-action" title="Actions" aria-expanded={menuFor === dbKey}
                onClick={() => setMenuFor(menuFor === dbKey ? undefined : dbKey)}>⋯</button>
            </div>

            {menuFor === dbKey && (
              <div className="qmongo-tree-menu" role="menu">
                <button type="button" role="menuitem" className="qmongo-tree-menu-item"
                  title={`Data, storage and index sizes (bytes), object and collection counts\n${reuseHint}`}
                  onClick={(e) => runQuery(database, tabTitle(database, "Stats"), databaseStatsCommand(), e)}>
                  Stats
                </button>
                {groups?.system.some((entry) => entry.name === "system.profile") && (
                  <button type="button" role="menuitem" className="qmongo-tree-menu-item" title={`${slowQueriesTitle}\n${reuseHint}`}
                    onClick={(e) => runSlowQueries(database, e)}>
                    Slowest queries
                  </button>
                )}
              </div>
            )}

            {dbOpen && (
              <div className="qmongo-tree-children" role="group">
                {collections?.status !== "loaded" && renderStatus(collections, "")}
                {groups && FOLDERS.filter((folder) => folder.id === "collections" || groups[folder.id].length > 0).map((folder) => {
                  const folderKey = key("folder", database, folder.id);
                  const open = expandedNodes.has(folderKey);
                  const entries = groups[folder.id];
                  return (
                    <div key={folder.id} role="treeitem" aria-expanded={open}>
                      <div className="qmongo-tree-row">
                        {toggleButton(folderKey, open, folder.label)}
                        <span className="qmongo-tree-label qmongo-tree-folder" title={folder.title}>{folder.label}</span>
                        <span className="qmongo-tree-count">{entries.length}</span>
                      </div>
                      {open && (
                        <div className="qmongo-tree-children" role="group">
                          {entries.length === 0 && <div className="qmongo-muted qmongo-tree-leaf">None</div>}
                          {entries.map((entry) => renderCollection(database, entry))}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

const TOOLTIP_JSON_LIMIT = 1500;

/** Indented JSON for a tooltip, cut off when long. Falls back to the text as-is if it is not strict JSON. */
export function formatJsonForTooltip(json: string): string {
  let text = json;
  try {
    text = JSON.stringify(JSON.parse(json), null, 2);
  } catch {
    // Extended JSON the browser cannot parse: show it unformatted
  }
  return text.length > TOOLTIP_JSON_LIMIT ? `${text.slice(0, TOOLTIP_JSON_LIMIT)}…` : text;
}

function renderStatus<T>(state: Loadable<T> | undefined, emptyText: string): JSX.Element | null {
  if (!state || state.status === "loading") {
    return <div className="qmongo-muted qmongo-tree-leaf">Loading…</div>;
  }
  if (state.status === "error") {
    return <div className="qmongo-error qmongo-tree-leaf" title={state.message}>Could not load: {state.message}</div>;
  }
  return state.items.length === 0 && emptyText ? <div className="qmongo-muted qmongo-tree-leaf">{emptyText}</div> : null;
}
