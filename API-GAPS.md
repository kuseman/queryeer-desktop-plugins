# Queryeer Plugin API Gaps

Things found while building plugins in this repository that a third-party plugin cannot do, or can only do by copying host internals. Each entry says what is missing, where the host has it internally, what this repo does instead, and a suggested fix.

Found while building: MongoDB (`plugins/mongodb`), the MySQL and MariaDB dialect (`plugins/mysql`, from F26), Kafka and Elasticsearch, and the dialects and catalogs that moved out of core in 0.24. Last updated: 2026-12-16. References are to the Queryeer Desktop repository at the commit named.

## Releases

- **0.20.0** (2026-11-19) took the gaps that were breaking or blocked an external engine plugin, so plugin authors adapted once: F26 and F27 (a JDBC dialect as a plugin, with managed drivers), the API shape fixes F6, F10 and F11, and D1 and D2. With it came backend `exports` and versioned `dependencies` ([`specs/v1-milestone.md`](specs/v1-milestone.md) 0.1 and 0.2).
- **0.21–0.23:** additive gaps as plugins hit them, e.g. F5's language features (0.22), B5 (0.22) and F29 (0.23).
- **0.24.0** (2026-11-28) moved the dialects and catalogs out of core and published the engine API packages `@queryeer/jdbc-api` and `@queryeer/payloadbuilder-api`, the first step of F28.
- **0.25.0** closes F21, F22, F23 and F24.
- **0.26.0** closes B6, B7 and F30, found by the MongoDB pilot of the metadata cache (queryeer-desktop #243), and F25 (`core.timeseries`, #244).
- **0.27.0** (2026-12-18) did F28's steps 1–3: services between plugins, and the JDBC and payloadbuilder frontends on the public API alone. The engine-specific `PluginContext` members are deprecated.
- **0.29.0** (not released yet) does the rest of F28 but the runtime removal: the engines moved to this repository, and the deprecated members left the `PluginContext` type.

Open: F4, F5 (JSON schemas), F8, B2 (needs design), F28 (removing the deprecated members at runtime, 1.0 at the latest), B8, B9, B10, D3, D4.

Priority:
- **P1**: a real plugin needs it or has to duplicate meaningful code.
- **P2**: friction or inconsistency.
- **P3**: documentation only.

## Status

"Working tree" and "not yet committed" in a row mean it was written before that release; everything marked fixed has shipped, except what says 0.25 or 0.26. The plugins here build against the published packages (`@queryeer/api` and the engine API packages from npm, the backend APIs from Maven Central).

| Gap | Priority | Status |
|---|---|---|
| F1 List/detail settings editor | P1 | ✅ Fixed in core: `components.CollectionSettingsListEditor` and `components.useCollectionSettingsPersistence`. MongoDB uses them. |
| F2 Form primitives and styles | P1 | ✅ Fixed in core: stable theme variables documented in `DEVELOPMENT-PLUGIN.md`. MongoDB's CSS uses them. |
| F3 Open Settings at a setting | P2 | ✅ Fixed in core: `settings.open(settingId?)`. MongoDB's ⚙ action and empty state use it. |
| F4 One call to register a file type | P2 | Open |
| F5 Monaco language features | P2 | Partly fixed in core (`0b1819f`): `editorLanguages.registerLanguage({ id, aliases, monarch, configuration })`, a plugin-defined language without validation. Completion, hover, parameter hints and diagnostics fixed for 0.22 on core's `feature/api-0.22.0` (`0eb51d4e`): `editorLanguages.registerCompletionProvider`, `registerHoverProvider`, `registerSignatureHelpProvider`, `registerDiagnosticsProvider`. MongoDB uses all four. Found while building it: `ProviderResult` didn't let an `async` provider return `null` (fixed for 0.23 on core's `feature/api-0.23.0`). JSON schemas still open. |
| F6 Inconsistent `Disposable` returns | P2 | ✅ Fixed in core (working tree, 2026-11-18): every `register*`, `subscribe` and `on*` returns a `Disposable`. Breaking: MongoDB moved to it with 0.20.0 |
| F7 Late settings registration | P2 | ✅ Fixed in core: `registerSettings` refreshes by itself. |
| F8 ID helpers | P3 | Open |
| F9 `@queryeer/api` version | P3 | ✅ Handled by the release workflow: `create-release.yml` sets `@queryeer/api` to the release version, and since `e0eb735` also the examples' and `DEVELOPMENT-PLUGIN.md`'s ranges. The next release must be a **minor** one (0.19.0). |
| F10 `invoke` return shape | P3 | ✅ Documented in core (working tree, 2026-11-18): `DEVELOPMENT-PLUGIN.md` §7.8 and the `invoke` doc comment |
| F11 Plugin identity declared twice | P3 | ✅ Fixed in core (working tree, 2026-11-18): identity only in `plugin.json`; `ExternalPluginManifest` has no `id`/`name`/`version`/`description` |
| F13 Persistence hook drops a pending save | P2 | ✅ Fixed in core: the hook flushes pending items on unmount and always calls the latest `persist`. MongoDB's workaround removed. |
| F14 New-file list ignores plugin file types | P1 | ✅ Fixed in core: types the setting doesn't mention are appended, and per-type New commands are registered lazily when the File menu is built. Cause 3 (menu rebuild) was already handled: bootstrap rebuilds the menu after `host.start`. Since 0.25 New offers query files (a query engine's types) and the types passed to `registerPreferredNewFileMimeType`; other creatable types once the user turns them on. |
| F15 `settings.open(id)` ignored after a search | P2 | ✅ Fixed in core: a pending request first clears the search and resolves only against the unfiltered tree. |
| F16 Open a new query tab with text (and run it) | P1 | ✅ Fixed in core (`975690c`): `createUntitledFile({ initialContent })` and `queryEngines.execute({ fileId, text? })`. Follow-ups in `150ef9f`: run requests aimed at a file are neither lost nor run late. MongoDB's `queryFiles.ts` uses it; its workaround is gone. |
| F17 Engine-scoped header strip in the query editor | P1 | ✅ Fixed in core: `queryEngines.registerEditorHeaderItem({ id, engineId, title, order, render })`, collapsible per file. Host keybindings work inside it; `data-keybinding-scope="input"` is a local opt-out. |
| F18 JDBC sidebar rebinds other engines' files to `jdbc` | P1 | ✅ Fixed in core: a MIME type claimed by an engine is owned by it. `bindEngine` and `updateFile` reject foreign bindings (the existing binding is kept), restore/registration drops misbound ones, and the JDBC view/selector only act on SQL files. |
| F19 Editor group steals focus from portalled popups | P3 | ✅ Fixed in core (`7de8251`): the group only takes focus for targets inside its own DOM node. MongoDB's button options still work and can stay. |
| F20 Grid context menu doesn't name its file | P2 | ✅ Fixed in core (`226cb33`): `TableOutputContextMenuContext` has `fileId` and `engineId`, and `registerProvider` returns a `Disposable`. `when` expressions see them as `tableSelection.fileId` and `tableSelection.engineId`. |
| F21 Plugins cannot read large cell values | P2 | ✅ Fixed in core for 0.25: `queryEngines.readLargeValue(ref)`, `DEVELOPMENT-PLUGIN.md` §7.8. MongoDB uses it for large-cell "Copy value" (#18) |
| F22 Warning on a successful query stays behind the grid | P2 | ✅ Fixed in core for 0.25: a query that completes without rows and with a warning or error message shows the Text output, unless the user picked an output during the run. Nothing to change in the plugin |
| F23 Plugins cannot store a secret | P3 | ✅ Fixed in core for 0.25: `settings.storeSecret(plaintext)` (in `settings`, next to `copySecrets`, not a new `security` namespace), `DEVELOPMENT-PLUGIN.md` §7.7. MongoDB's "Fill from connection string" keeps the password with it (#18) |
| F24 `@outline-pattern` only works for core's own text types | P2 | ✅ Fixed in core for 0.25: both parts, for every type with content category `"text"`, also those registered later, and `hasProvider` counts supplementary providers. Found while testing it: a pattern couldn't contain `\/`, so `//`-comment patterns never matched, and a pattern that can match nothing froze the outline; both fixed. `.mongo` files get sections with no plugin change |
| F25 No charts or live dashboards | P2 | ✅ Fixed in core for 0.26 (#244, on `feature/api-0.26.0`): `core.timeseries`, `context.timeseries.registerDashboard`/`openDashboard`, `components.TimeSeriesChart`, `invoke`'s `signal`. MongoDB's server overview uses it |
| F26 No public API for a JDBC dialect's frontend | P1 | Items 1–4 fixed in core (`feat/plugin-api-0.20`): forms from the backend dialect's fields, `context.jdbcDialects`, and the template registries `context.jdbcTreeActions`, `context.symbolActions`, `context.whenExpressions` (4 in `9903535`). Item 5 (plan toggle) fixed in the working tree with no new API. Item 6 moved to F28 (Phase 0.4), decided 2026-11-18. |
| F27 External JDBC drivers cannot be managed | P1 | ✅ Fixed in core (`bc6f890`): any registered driver, after the user approves its first install. Checked by hand on 2026-11-17 with the MySQL plugin: installed from a zip, driver approved and downloaded from the UI, queries against MariaDB 11.8, no jar copied by hand |
| F28 Engine-specific API lives in `@queryeer/api` | P1 | Mostly done for 0.27 (core's `feature/api-0.27.0`): `context.services` with `JDBC_SERVICE` and `PAYLOADBUILDER_SERVICE`, and core's JDBC and payloadbuilder frontends use only the public API, enforced by a lint rule. `jdbcDialects`, `jdbcTreeActions`, `jdbcTreeContextMenu` and `payloadbuilderCatalog` are deprecated; `jdbcDrivers` stays in core. Done since: this repository's plugins use the services; with 0.29 the engines live in this repository (`plugins/jdbc`, `plugins/payloadbuilder`, their types in `@queryeer/jdbc-api` and `@queryeer/payloadbuilder-api`), and the deprecated members are off the `PluginContext` type, still provided at runtime with a warning (Queryeer's `deprecated-engine-members.ts`). Left: removing them at runtime, 1.0 at the latest |
| F29 A plugin's frontend can reach its backend only as a query engine | P1 | ✅ Fixed in core (0.23): backend `context.actions().register(action, handler)`, frontend `context.backend.invoke(action, payload, { silent, timeoutMs })`, stdio `plugin.invoke`, documented in `DEVELOPMENT-PLUGIN.md` §5.5.1. Found when the Kafka plugin's topic list and connection test would otherwise have gone through payloadbuilder's engine. Kafka uses it, with the type from `@queryeer/api` |
| F30 `BackendNotReadyError` can't be recognised from a plugin | P2 | ✅ Fixed in core for 0.26 (on `feature/api-0.26.0`): code `BACKEND_NOT_READY` and `isBackendNotReadyError(error)`. MongoDB uses it. `context.backend.whenReady()` left open |
| B1 File session on rebind | P1 | ✅ Fixed in core: `bindEngine` sends a binding-aware `file.change`. Deferred until the next edit when the host cannot resolve the text. |
| B2 Columns fixed at result-set start | P2 | Open (needs design) |
| B3 Warning severity | P2 | ✅ Fixed in core: `OutputSeverity.WARNING` / `"warning"` end to end. |
| B5 Plugin catalogs get no SQL editor services | P2 | ✅ Fixed in core for 0.22 (`249cc94c` on `feature/api-0.22.0`): `PayloadbuilderCatalogSqlEditorServices.systemTables()`. MongoDB 0.3.0 uses it (checked in the app 2026-11-22). Found while testing it: quoted names such as `mongo#"db".orders` got no columns (fixed for 0.23, `b8daf934` on `feature/api-0.23.0`), and a view in the database broke `sys#columns` for every collection (fixed in payloadbuilder 1.17, `637a709`). Columns beyond `sys#columns`, looked up per referenced table (MongoDB samples documents), come from `systemTables(TableColumns)` in core 0.23 (uncommitted on `feature/api-0.23.0`). |
| B6 The metadata cache records usage of any path | P1 | ✅ Fixed in core for 0.26 (on `feature/api-0.26.0`): a use is ignored when a complete crawl shows the path isn't a level. MongoDB's own check removed |
| B7 A level's status doesn't say whether its own crawl failed | P2 | ✅ Fixed in core for 0.26 (on `feature/api-0.26.0`): `lastCrawl` on `MetadataLevelStatus`. MongoDB reads it |
| B8 `metadata.refresh` has no depth | P3 | Open |
| B9 No partial failure inside a level | P2 | Open (needs a decision): MongoDB uses an `error` attribute the panel doesn't show |
| B10 Browsing counts as much usage as a query | P3 | Open: MongoDB throttles browsing itself; revisit when a second plugin does |
| P1 Payloadbuilder's Mongo catalog can't trust invalid certificates | P3 | ✅ Fixed in payloadbuilder 1.16.0: catalog property `tlsAllowInvalidCertificates`, which MongoDB's catalog sets (2026-11-20) |
| B4 Runner working directory | P3 | ✅ Fixed in core: `queryeer.builtins.dir` / `QUERYEER_BUILTINS_DIR`. MongoDB's smoke test uses it. |
| D1 Developer plugin folders | P1 | ✅ Fixed in core (working tree, 2026-11-19): `QUERYEER_DEV_PLUGINS`, `DEVELOPMENT-PLUGIN.md` §8.4 |
| D2 Public backend restart | P1 | ✅ Fixed in core (working tree, 2026-11-19): command `core.backend.restartAndReload` (Restart Backend and Reload), which reloads the window after the restart |
| D3 Jar locking on Windows | P2 | Partly fixed in core (0.20.0): the backend loads copies of developer plugin folders. Installed plugins are still loaded in place, so an update or uninstall applies on the next start |
| D4 Watch mode for external plugins | P2 | Partly covered (2026-11-19): under core's `npm run dev`, Vite reloads the window when a developer folder's frontend changes. No watcher for jars; Restart Backend and Reload is in the status bar instead |

## Frontend (`@queryeer/api`)

### F1 (P1): List/detail settings editor
- **Missing:** a list/detail editor for collections in settings (add, clone, delete, select, a detail pane, invalid markers, read-only mode).
- **Internal today:** `core.settings/CollectionSettingsListEditor` (`CollectionSettingsListEditor`, `useCollectionSettingsPersistence`). Every builtin connections editor uses it: JDBC, Payloadbuilder MongoDB, Elasticsearch, Kafka.
- **Workaround here:** `plugins/mongodb/frontend` has its own list/detail editor and debounced persistence.
- **Suggestion:** expose both on `PluginContext.components` (like `PasswordFieldInput`), with a typed props contract.

### F2 (P1): Settings form primitives and styles
- **Missing:** shared form components and styles for settings: field and label layout, text input, select, checkbox, error text, help text, buttons.
- **Internal today:** builtin editors use host CSS classes such as `payloadbuilder-catalog-input`, `payloadbuilder-settings-detail-grid` and `payloadbuilder-settings-error`. Those are private to one builtin plugin.
- **Workaround here:** the plugin ships its own CSS built on the theme variables `--border`, `--bg-0`, `--text-0`, `--text-1` and `--ui-font-size-sm`.
- **Suggestion:** expose a small set of form components on `PluginContext.components`. Alternatively, document a stable set of CSS classes and theme variables as part of the API. Today the theme variables are an undocumented contract.

### F3 (P2): Open Settings at a specific setting
- **Missing:** a public way to open Settings at a particular setting or section.
- **What exists:** the public command `core.settings.open` takes no arguments and opens the Settings home. `commands.executeCommand(commandId)` cannot pass arguments either.
- **Internal today:** builtins use the internal `getCoreSettingsService().openModalForSetting(settingId)`. Payloadbuilder's sidebar ⚙ action does this.
- **Workaround here:** the MongoDB view's ⚙ action runs `core.settings.open`, and the view tells the user to go to Query Engine → MongoDB.
- **Suggestion:** `context.settings.open(settingId?)`, or command arguments for `core.settings.open`.

Not a gap: engine-specific panels. They already work through `layout.registerView({ when: "activeFile?.mimeType == '…'" })`, with `render` receiving `activeFile`, exactly as JDBC's "SQL Databases" and Payloadbuilder's catalog views do. The MongoDB plugin's connection and database pickers use this.

### F4 (P2): One call to register a file type
- **Missing:** a single call to register a file type.
- **Internal today:** `core.files/mime-registration.ts` (`registerMimeTypeBundle`, `createExtensionMimeResolver`).
- **What plugins do instead:** call 6–7 separate methods:
  - `registerMimeResolver`
  - `capabilities.registerCapabilities`
  - `registerLabel`
  - `registerContentCategory`
  - `registerPreferredExtension`
  - `registerPreferredNewFileMimeType`
  - `mimeIcons.registerMimeIcon`
- **Also:** several of those are optional (`?`) on `MimeCapabilityRegistry`, so plugins have to null-check host methods that always exist in practice.
- **Suggestion:** `context.files.registerFileType(MimeTypeRegistration & { icon?, preferredForNew?, monacoLanguageId? })` returning a `Disposable`, and make the always-present methods non-optional.

### F5 (P2): Monaco language features beyond a MIME mapping
- **Today:** `editorLanguages.registerMimeType(mime, "json")` maps a file type to an existing Monaco language.
- **Missing:** a plugin cannot register a JSON schema, completion, hover or diagnostics for its language. Completion and hover are wired to `sql` only (`core.queryengine/sql-completion-language.ts`, `sql-hover-language.ts`).
- **Suggestion:** a language-features contribution backed by `queryEngines.invoke` actions, generalising the `sql.complete` / `sql.hover` / `sql.symbolAtPosition` actions to any engine and language.
- **Fixed in core (2026-11-21, for 0.22):** `editorLanguages.registerCompletionProvider(languageId, provider)`, `registerHoverProvider`, `registerSignatureHelpProvider` and `registerDiagnosticsProvider` (asked after a pause in typing), with the existing provider types of `@queryeer/api/editor/EditorApi`. The `document` a provider gets carries the open file's `fileId`, so the provider asks its own backend with `queryEngines.invoke`; core adds no backend action. Documented in `DEVELOPMENT-PLUGIN.md` §7.2.1 and §7.2.2.

- **Minimal slice, needed first:** MongoDB's shell syntax (`db.orders.find({...}).sort({...})`, TODO item 5) cannot live in a `json`-mapped editor: Monaco's JSON validation marks it as an error. Mapping to `javascript` doesn't work either, because a JSON command document at the start of a line parses as a block statement and is flagged too. A plugin needs to register its own language before any completion work:
  ```ts
  editorLanguages.registerLanguage({
    id: "mongodb",
    monarch,        // Monaco Monarch tokenizer
    configuration,  // brackets, comments, auto-closing pairs
  }): Disposable
  ```
  with no validation, then `registerMimeType(MIME, "mongodb")` as today. Completion and hover (above) can follow later.

### F6 (P2): Inconsistent `Disposable` returns
- **Return a `Disposable`:** `queryEngines.*`, `editorLanguages.*`, `capabilities.registerCapabilities`.
- **Return nothing:**
  - `settings.registerSettings`, `registerAdvancedRenderer`, `registerAdvancedValidator`
  - `files.registerMimeResolver`
  - `mimeIcons.registerMimeIcon`
  - `layout.registerToolbarAction`
  - `commands.registerCommand`
- **Consequence:** `deactivate` cannot clean up consistently.
- **Suggestion:** return a `Disposable` from every `register*`.
- **Decided (2026-11-18):**
  - Every `register*`, `subscribe` and `on*` reachable from `PluginContext` returns a `Disposable`, including the `subscribe` methods and `fileMediator.onActiveFileChanged`, which returned an unsubscribe function, and the assistant's `register*Contribution`. 0.20.0 breaks anyway, so authors adapt once.
  - Disposing removes the registration, unless a later one with the same id replaced it. Disposing twice does nothing. The UI isn't required to update when a contribution is removed: plugins are only deactivated when the app quits. Live removal can come with D1.
- **Fixed in core (working tree on `feat/plugin-api-0.20`):** about 40 methods. Shared helpers in `core/plugin-runtime/disposables.ts`. Documented at the start of `DEVELOPMENT-PLUGIN.md` §7.
- **For this repository, when MongoDB moves to `@queryeer/api` 0.20:** `MongoConnectionView.tsx` and `MongoQueryBar.tsx` call the functions `settings.subscribe` and `files.subscribe` returned; they must call `dispose()` instead. Until then, MongoDB built against 0.19 throws in those components' effect cleanup on a 0.20 app, so MongoDB needs a release for 0.20.0. `plugin.tsx` already handles both shapes. Decided 2026-11-18: no compatibility shim in core (nobody uses MongoDB yet); MongoDB moves when 0.20.0 is released.

### F7 (P2): Late settings registration has no public refresh
- **Activate-time registration works:** settings registered during `activate` work because bootstrap calls `refreshSchemaFromRegistry()` and `syncRegistryModules()` after `host.start` (`renderer/shell/bootstrap.ts`).
- **The gap:** settings registered later (lazily) have no public way to refresh. Builtins call the internal `getCoreSettingsService().refreshSchemaFromRegistry()` themselves.
- **Suggestion:** have `settings.registerSettings` refresh by itself, or add `settings.refresh()`.

### F8 (P3): ID helpers
- **Internal today:** `generateConnectionId` (`core/utils/ids.ts`, which is `crypto.randomUUID()`).
- **Workaround here:** plugins use `crypto.randomUUID()` directly.
- **Suggestion:** document `crypto.randomUUID()` as the expected connection-ID format so plugin connections look like builtin ones.

### F9 (P3): `@queryeer/api` version
- **Mismatch:** in commit `52bc815`, `packages/api/package.json` is `0.18.0`, while `DEVELOPMENT-PLUGIN.md` and the examples require `^0.19.0` for the new APIs.
- **Fix:** bump it in the release, otherwise `^0.19.0` cannot resolve.
- **Resolved:** no manual bump is needed.
  - `create-release.yml` runs `npm version` for both `@queryeer/app` and `@queryeer/api`. The bump type defaults to `minor`, so the next release is 0.19.0.
  - Since `e0eb735`, the same release commit also sets the `@queryeer/api` ranges in `plugins-examples/*/package.json` (both peer and dev) and in the guide's snippets. The step fails if any range is missed.
  - **Watch for:** starting the release as a patch would publish the new APIs as 0.18.1, which `^0.19.0` doesn't match.

### F10 (P3): `invoke` return shape
- **Behaviour:** `context.queryEngines.invoke` resolves to the backend provider's return value. Over the raw stdio protocol, the same value arrives as `response.result.result`.
- **Fix:** worth one line in `DEVELOPMENT-PLUGIN.md` for people writing tests or tools against the protocol.

### F11 (P3): Plugin identity is declared twice
- **Duplication:** a full-stack plugin declares its identity in `plugin.json` (`id`, `name`, `version`) and again in the frontend `PluginModule.manifest`.
- **What the host checks:** that the IDs match (`plugins/discovery.ts`), but not the versions. The plugin's version also lives in the backend `pom.xml`.
- **Workaround here:** the packaging script checks that `pom.xml` and `plugin.json` agree. The frontend manifest version is maintained by hand.
- **Suggestion:** let the host fill the frontend manifest's `id`/`name`/`version` from `plugin.json` (it already overwrites `plugin.manifest` with the module manifest), so the frontend only declares `kind` and `dependencies`.
- **Decided (2026-11-18):** `plugin.json` is the only source of an external plugin's identity: `id`, `name`, `version` and `description`.
  - `ExternalPluginManifest` (new, with `ExternalPlugin` and `ExternalPluginModule`) has no such fields, so setting them doesn't compile against 0.20.
  - A plugin built for 0.19 that still sets them loads; the values are ignored, with a console warning for any that differ. A first version refused a mismatch, which broke a user's plugin whose frontend name differed from `plugin.json`; the user chose a single source over a check.
  - The frontend `dependencies` stay in the frontend manifest: they are frontend plugin ids, while `plugin.json`'s are backend ids with versions.
  - `context.plugin` (`id`, `name`, `version`, `description`, new) gives a plugin its own identity at runtime, so it doesn't hard-code its id for a settings `moduleId` or metadata keys.
- **For this repository, when MySQL and MongoDB move to `@queryeer/api` 0.20:** drop `id`, `name`, `version` and `description` from their frontend manifests and type them as `ExternalPlugin` / `ExternalPluginModule`. Read the id from `context.plugin.id` where the `PLUGIN_ID` constants are used, and add `plugin` to the test fixtures that cast to `PluginContext` (they would throw, and the casts hide it from the compiler). The packaging check of `pom.xml` against `plugin.json` stays.

### F13 (P2): Persistence hook drops a pending save on unmount
- **Behaviour:** `useCollectionSettingsPersistence` clears its debounce timer on unmount instead of flushing it (`core.settings/CollectionSettingsListEditor.tsx`, the `useEffect` cleanup calls `clearTimer`).
- **Consequence:** an edit made less than `debounceMs` (300 ms) before the Settings view closes is never persisted. This affects every builtin editor using the hook too.
- **Workaround here (removed):** `ConnectionsSettingsEditor.tsx` tracked the pending value and wrote it in its own unmount cleanup until the fix landed in core.
- **Suggestion:** have the hook remember the last pending items and call `persist` with them on unmount.

### F14 (P1): New-file list ignores file types registered by plugins
`core.files` builds its New-file state in `activate`, before external plugins have registered their creatable MIME types (all references are to `core.files/plugin.tsx`). It affects every plugin that adds a file type, confirmed with MongoDB's `.mongo`.

1. **Missing from New lists:** `listConfiguredNewFileMimeTypeOptions` (141–172) only lists types present in the `core.files.mimeTypes` setting. The stored value, or the `defaultMimeTypes` captured at activation (251–268), never contains a plugin's type, so it is missing from the toolbar's New dropdown.
   - Workaround: untick and re-tick it under Settings → Files → Mimetype, which saves a list that includes it.
2. **File menu does nothing:** commands `core.files.new.fromMime.<mime>` are registered only for types known at activation (440–450). The File → New menu items point at those commands (622), so File → New → *plugin type* does nothing. The toolbar dropdown works because it calls `createNewFileFromMimeType` directly (511).
3. ~~**Menu never rebuilt:** the File menu is rebuilt only on settings changes (385–389), so it is not rebuilt after plugins register their types.~~ Not a bug: `bootstrap.ts` calls `host.rebuildMenu()` after `host.start()`, which re-evaluates `dynamicItems`.
- **Suggestion:**
  - treat creatable types the setting doesn't mention as enabled, and hide only types explicitly unticked
  - register the per-type commands lazily, or give menu items a direct handler
  - rebuild the menu once external plugins have started

### F15 (P2): `settings.open(settingId)` ignored when a search was active
- **Behaviour:** `SettingsModalHost.tsx` (66–79) resolves the requested setting in the current tree before the search is cleared. The search text (`queryInput`/`query`) stays in state after the modal closes.
- **Consequence:** if the previous visit used the search box, the requested setting is often not in the filtered tree. The lookup fails, the old section stays selected, and the request is discarded.
- **Confirmed:** after searching for "mime", MongoDB's "Add connection…" opened Mime types. The second click worked.
- **Scope:** every `openModalForSetting` caller is affected: JDBC drivers, Assistant, Explorer, Payloadbuilder catalogs, and now `settings.open` for plugins.
- **Suggestion:** when a request is pending and a search is active, clear the search and return. Resolve the target, and drop the request, only once the unfiltered tree is in place.

### F16 (P1): Open a new query tab with text, and optionally run it
- **Missing:** a public way to create a query tab with initial content and run it.
- **Internal today:** builtin tree and table actions (JDBC "new query and execute", table actions, Flow's new document) use:
  - `getEditorRegistryHost().applyRecoveredContent(fileId, text)` to seed the new tab
  - `getQueryEngineService().requestExecute({ textOverride, fileIdOverride })` to run it

  Neither is public. `createUntitledFile` only offers `cloneFromFileId`.
- **Workaround here** (`plugins/mongodb/frontend/src/queryFiles.ts`):
  1. create the file
  2. `bindEngine` and set editor state
  3. wait on `editors.onActiveEditorChanged` until the new tab's editor is active
  4. `editor.content.setContent(text)`
  5. wait a frame, then `commands.executeCommand("core.queryengine.execute")`

  This depends on timing (editor mount, command enablement) and on the new tab becoming active.
- **Suggestion:** `fileMediator.createUntitledFile({ ..., initialContent })` plus `queryEngines.execute({ fileId, text? })`. Or a single `queryEngines.openQuery({ mimeType, title, text, engineBinding, editorState, execute })`.
- **Fixed** in `975690c`, with follow-ups in `150ef9f`:
  - A request is no longer lost when the editor switches to the file while it is still starting another run. The request waits and runs once that start finishes.
  - A request aimed at a file that no editor shows expires after 10 seconds (`TARGETED_EXECUTE_REQUEST_TTL_MS`) instead of running much later. Expired requests are logged with `console.debug`.
  - An editor that defers a request holds it (`holdExecuteRequest`), which clears the expiry, so a slow start such as a vault unlock prompt doesn't drop it. Every path a request can take to the editor holds it: a file switch, a finished start, and the execute-request listener when the file is already shown.
  - If the editor leaves the file before taking a held request, it releases it (`releaseExecuteRequest`), which restarts the 10 seconds.
- **Older issue, fixed in `5b1c8d8`:** an untargeted run request that the active editor turns down, because it is still starting a run, is now dropped instead of staying queued. Untargeted requests also get the 10-second limit as a backstop.
- **Plugin side:** MongoDB isn't affected, because it runs either a tab it just created or the active tab, where no other run is starting.

### F17 (P1): Engine-scoped header strip in the query editor
- **Missing:** a place for a query engine to render UI at the top of its query editor, between the tab strip and the text.
- **Available today, and why each falls short:**
  - `queryEngines.registerEditorStatusItem`: engine-scoped and per file, but it is the status strip at the bottom, sized for labels.
  - `layout.registerToolbarAction`: can be limited to a MIME type with `when`, but it only offers actions, selects and menus, with no text inputs, and it sits in the global toolbar rather than the editor.
  - `layout.registerEditor`: the plugin would have to rebuild the whole query editor, including execution, the results grid, progress and cancel. Those parts are not public.
- **Use cases:**
  - MongoDB query bar (Filter / Projection / Sort / Limit, paging), which today sits in the sidebar view (`MongoQueryBar.tsx`)
  - JDBC query parameters or a schema picker
  - an Elasticsearch index picker
- **Suggestion:** mirror the status-item API:
  ```ts
  queryEngines.registerEditorHeaderItem({
    id, engineId?, order?,
    render: (context: QueryEditorStatusItemContext) => ReactNode // { fileId, file, outputContext }
  }): Disposable
  ```
  - The query editor renders the contributions for the bound engine in a strip above Monaco, and no strip when none render anything.
  - The strip is horizontal and wraps when narrow.
  - It can be collapsed per file.
- **Plugin side:** `MongoQueryBar` already takes `{ context, file }` and owns its state, so moving it is a one-line mount change.

### F18 (P1): JDBC sidebar rebinds other engines' files to `jdbc`
- **Symptom:** after a restart, a `.mongo` tab ran into JDBC's "No connection is associated with this file…", although MongoDB's sidebar showed a connection and database. The workspace had saved the file as `engineBinding: { engineId: "jdbc" }` with no connection.
- **Cause** (`core.queryengine.jdbc`):
  1. `JdbcNavigationView` follows the active file through its own `fileMediator.onActiveFileChanged` subscription, independently of the view's `when: activeFile?.mimeType == 'application/sql'`.
  2. When the active file changes to a non-SQL file, the view can render once more before the `when` hides it. It mounts `JdbcConnectionSelector` (keyed by file id) for that file.
  3. The selector's mount effect (`JdbcConnectionSelector.tsx`, "Sync context metadata on mount") sees a `connectionId` that is not an enabled JDBC connection. It treats it as a removed connection and calls `fileMediator.bindEngine(fileId, "jdbc", undefined)`.
  4. Any query file bound to another engine with a connection is rebound to JDBC this way. The binding is persisted, so later executions go to the JDBC engine.
- **Fix, two levels:**
  1. **The bug:** `JdbcNavigationView` renders the selector only for SQL files (`mimeType == 'application/sql'`). The selector's mount effect only touches files whose `engineBinding.engineId` is `"jdbc"`; `syncJdbcFileMetadata` already checks this.
  2. **The invariant:** a file whose MIME type is claimed by a registered engine (`queryEngines.registerEngine({ mimeTypes })`) can only be bound to that engine. `fileMediator.bindEngine` rejects any other `engineId`, returning `undefined` and logging a warning naming the caller's engine. Restoring the workspace drops such a binding and falls back to the MIME owner. Then no engine, builtin or plugin, can capture another engine's files, and this class of bug can't come back. Files with no engine of their own, like plain text, keep free binding.
- **Related:** the query editor header (F17) and status bar pick the engine binding-first (`engineBinding.engineId ?? MIME owner`), so a misbound file also shows the wrong engine's items. With the invariant (level 2) the binding always matches the MIME owner, so they need no change.
- **Test:** switch from a SQL tab to a `.mongo` tab bound to `{ engineId: "mongodb", connectionId: "x" }` and assert the binding is unchanged. Also call `bindEngine(mongoFileId, "jdbc")` and assert it is rejected.
- **Plugin side:** no workaround. A plugin shouldn't have to police its files' bindings. To recover an affected tab today, Ctrl+click an action in the MongoDB explorer, which rebinds the current tab to MongoDB, or copy the text into a new MongoDB tab.

### F19 (P3): Editor group steals focus from portalled popups
- **Behaviour:** the editor group's `onMouseDownCapture={focusEditorGroupFromPointer}` (`renderer/shell/ShellApp.tsx:922`, defined at 800) moves focus to the editor group unless the target is an input, button or similar control.
- **Why plugins hit it:** React events from a portal bubble through the React tree, not the DOM tree. A popup that a header item (F17) or any editor contribution portals to `document.body`, for example so the text pane's `overflow: hidden` does not clip it, still runs this handler. A mousedown on a non-control element in the popup (a `div` list option) moves focus out of the plugin's input. The input's blur then closes the popup before the option's handler runs.
- **Workaround here:** the query bar's combobox options are `<button type="button" tabIndex={-1}>` with `onMouseDown` `preventDefault()`. `MongoQueryBar.test.tsx` wraps the bar in a copy of the host handler (`HostEditorGroup`) to keep this covered.
- **Suggestion:** ignore events whose target is outside the group's own DOM node: `if (!(event.currentTarget as Node).contains(event.target as Node)) return;`.

### F20 (P2): Grid context menu doesn't name its file
- **Missing:** `TableOutputContextMenuContext` has `resultSetIndex`, `columns`, `selection` and `cellValuesByRow`, but not the file whose results are shown. The grid has it: `TableGrid` receives `fileId` and builds the menu context without it (`core.queryengine.output.table/plugin.tsx:454`).
- **Use case:** MongoDB's "Filter by this value" (TODO item 3) adds a condition to the query bar of the file the grid belongs to. Using the active file instead is a guess that breaks with split editors or when focus is elsewhere.
- **Suggestion:** add `fileId?: string` (and, for convenience, the file's `engineId`) to `TableOutputContextMenuContext`. `registerProvider` should also return a `Disposable` (F6).
- **Fixed** in `226cb33`. `getItems` receives `fileId` and `engineId`, and `registerProvider` returns a `Disposable`. Disposing a stale registration doesn't remove a provider that replaced it.
- **`when` expressions:** provider, item and user table action `when` expressions see the same values as `tableSelection.fileId` and `tableSelection.engineId`, registered as when-expression variables, e.g. `when: "tableSelection.engineId == 'mongodb'"`.

### F21 (P2): Plugins cannot read large cell values
- **Missing:** a cell over the backend's inline limit (16 KB by default) reaches the grid as a `QueryLargeValueCell` with a `preview` and a `ref`. The host reads the full value with `queryengine.largeValue.read` (the value preview dialog, Ctrl+C), but `PluginContext` has no way to do the same, so a table context menu item only ever sees the preview.
- **Use case:** MongoDB's "Copy value as Extended JSON" on a large embedded document. The item is left out for large cells today; "Copy document" works around it by fetching the document again by `_id`, which is not possible for an aggregation's output.
- **Suggestion:** `queryEngines.readLargeValue(ref): Promise<{ content: string; logicalType: string; contentType?: string }>`, scoped to cells of results the plugin's engine produced.
- **Fixed in core (0.25):** `queryEngines.readLargeValue(ref)` resolves to `{ ref, content, logicalType, byteLength, contentType? }`. Not scoped to the plugin's engine: frontend plugins share the renderer and could reach the host's read anyway, so the scoping would protect nothing. A value lives until its file runs again, closes, or the backend restarts, so a plugin reads it when the user acts on the cell.

### F22 (P2): A warning on a successful query stays behind the grid
- **Missing:** the query editor selects the Text output only when an execution fails (`setPanelSelectedPrimary(…, TEXT_OUTPUT_PRIMARY_ID)` on the failure paths in `core.queryengine/QueryEditorComponent.tsx`), and the Plan output when a plan artifact arrives. A query that completes with a `WARNING` (or `ERROR`) message keeps the grid in front, which then says "No rows returned.", so the explanation is one click away and easy to miss.
- **Use case:** MongoDB warns when an empty result comes from a collection that does not exist (`{ find: "product" }` when the collection is `products`). The query succeeds, as it does in MongoDB, so the warning is the only hint. JDBC warnings on empty results (e.g. SQL Server messages) would show up the same way.
- **Suggestion:** on `queryengine.completed`, select the Text output when the execution produced a `warning` or `error` message and returned no rows, unless the user picked an output during the run or a file output is active. Rows still win: a warning next to real results should not hide them.
- **Not worked around** in the plugin: completing with `features` that leave out `rows` would hide the grid, and failing the query would turn a valid MongoDB read into an error.
- **Fixed in core (0.25)** as suggested, for every engine: Info messages ("0 rows affected") leave the grid in front.

### F23 (P3): Plugins cannot store a secret
- **Missing:** a secret reaches the vault only by typing into the host's `PasswordFieldInput`. A plugin cannot create a secret from a value it already has: `PasswordFieldInputProps` takes a `valueRef` and reports a new ref, and `PluginContext` has no vault access.
- **Use case:** MongoDB's "Fill from connection string" reads `mongodb://user:password@host/…`. It fills every field but the password and asks the user to type the password again, which they just pasted.
- **Suggestion:** `security.storeSecret(value): Promise<SecretRefValue>` (prompting for unlock like `PasswordFieldInput` does), or an `initialValue` on `PasswordFieldInput` that it stores as if typed.
- **Fixed in core (0.25):** `settings.storeSecret(plaintext)`, next to `settings.copySecrets`. It unlocks the vault if needed and always returns a new reference, which a `PasswordFieldInput` showing the row picks up. The secret it supersedes is kept: deleting it could take the password of a row that shares it, or of a setting whose save failed.

### F24 (P2): `@outline-pattern` only works for core's own text types
- **Missing:** the custom-pattern outline (`@outline-pattern: /…/` in the first 20 lines, `core.editor/texteditor/outline-providers/custom-pattern-provider.ts`) is registered as a supplementary provider only for a fixed list of core MIME types (`application/json`, `application/sql`, `text/plain`, … in `core.editor/texteditor/plugin.tsx`). A plugin's text type never gets it, even when registered with content category `"text"`, and the provider is not exported for plugins to register themselves.
- **Second part:** `TextEditorOutlineCapability` (and `TextEditorCapabilities`) return no symbols unless `hasProvider(mimeType)`, which only counts main providers. A type with only supplementary providers shows an empty outline.
- **Use case:** `.mongo` files: `// @outline-pattern: /\/\/##(.*)/` with `//## Section` comments, as users do in SQL files with `--`. The directive syntax already accepts `//`.
- **Suggestion:** register the custom-pattern provider for every MIME type whose content category is `"text"` (including ones registered later by plugins), and let `hasProvider` (or the capability) count supplementary providers too. Alternatively export the provider through the API so plugins can register it for their types.
- **Plugin side meanwhile:** MongoDB registers its own main outline (one entry per statement), as core does for JSON and SQL. That satisfies the `hasProvider` check, so only the first part is left.
- **Fixed in core (0.25):** the custom-pattern provider applies to every type with content category `"text"`, also those registered after the text editor activates, and `hasProvider` counts supplementary providers. Two bugs turned up while testing with `.mongo`: a pattern couldn't contain an escaped slash, so `/\/\/##\s*(.*)/` never matched, and a pattern that can match nothing (`/x*/`) froze the outline. Both are fixed. Nothing to change in MongoDB.

### F25 (P2): No charts or live dashboards
- **Missing:** any way for a plugin to show values over time. Core has no chart component: `core.graph` draws node-and-edge graphs (query plans), and query outputs are sent once, when a query finishes.
- **Use cases:**
  - MongoDB: a live cluster overview (operations per second, connections, cache, queues, replication lag, slowest current operations), for a quick look next to Grafana
  - Elasticsearch (later plugin): cluster health, indexing and search rates, JVM heap, thread pool rejections
- **Available today:** `queryEngines.invoke` can fetch a sample from the plugin's backend on demand, and `layout.registerEditor` can open a custom tab. So polling is possible without core changes. What is missing is the chart, the rate maths for cumulative counters, and the dashboard tab with its polling lifecycle. Each plugin building those would bring its own chart library and its own look.
- **Suggestion:** a `core.timeseries` module:
  - `timeseries.openDashboard({ id, title, intervalMs, metrics, panels, sample })`
  - metrics of kind gauge, counter (core computes per-second rates and handles resets) or ratio (e.g. average latency)
  - panels: line charts, stat tiles and a table refreshed on each poll
  - plus `components.TimeSeriesChart` for embedding a chart in a plugin's own UI

  Full proposal, including the lifecycle, rendering and the MongoDB overview as first user: [`specs/core-timeseries.md`](specs/core-timeseries.md).
- **Plugin side meanwhile:** nothing. MongoDB waits for core rather than drawing its own charts.
- **Fixed in core for 0.26 (#244, on `feature/api-0.26.0`):** as proposed, with the open questions decided on 2026-11-30: a plugin registers a factory per dashboard kind (`context.timeseries.registerDashboard(kind, factory)`) and opens dashboards with params (`openDashboard(kind, params)`), so a tab restored after a restart can make its dashboard again, stopped until Start. uPlot draws the charts. `context.backend.invoke` takes a `signal`. The design moved to Queryeer's `documentation/TIMESERIES_SPEC.md`; the plugin guide has it in §7.17. MongoDB's server overview is the first user.

### F26 (P1): No public API for a JDBC dialect's frontend
- **Need:** an external JDBC dialect (MySQL and MariaDB here) needs a connection form, its connections in the JDBC sidebar, and its files bound to the JDBC engine, like the built-in dialects.
- **What is public already** (`api/src/contracts/queryengine/`): the types `JdbcDialectContribution` and `JdbcDialectConnectionFormProps` (`{ connectionId, properties, password?: SecretRefValue, readonly, onChange(patch) }`), `context.jdbcDrivers`, `context.jdbcTreeContextMenu`, `context.components.PasswordFieldInput`, `JdbcNavigationTypes`. The dialect dropdown in JDBC settings is filled by the **backend** (`jdbc.connection.dialects`), so a dialect registered in the backend registry is listed without frontend work.
- **What is missing** (from the three built-in dialect frontends, `packages/app/src/plugins/core.queryengine.jdbc.{sqlite,postgres,sqlserver}`, mapped on 2026-11-17). In order of need for a Postgres-like dialect such as MySQL:
  1. **Registering a dialect.** `registerJdbcDialect(contribution)` (`core.queryengine.jdbc/jdbc-dialect-registry.ts`) is a module-level map with no `PluginContext` field; the public `JdbcDialectContribution` type is read only by it. It also turns on query-plan support (`supportsQueryPlan`). Without it an external dialect gets the generic URL/username/password form. Suggested: `context.jdbcDialects.registerDialect(contribution): Disposable`.
  2. **Field rules are hard-coded.** `JdbcConnectionsSettingsEditor.tsx` builds a connection's subtitle (`buildSubtitle`) and its validation (`buildRowErrors`) from the property names `filePath`, `host`, `port`, `database`. A dialect with other fields gets no subtitle or validation. Suggested: optional `subtitle(properties)` and `validate(properties)` on the contribution, with today's logic as the default; also optional `defaults` (the Postgres form only displays 5432 and never stores it).
  3. **Form styles.** The built-in forms use the `jdbc-settings-*` classes from `core.queryengine.jdbc/jdbc-settings.css`. A plugin has to copy them. Suggested: form-row components on `context.components` (label, text, number, select, password row), or the stylesheet documented as public classes like the theme variables (F2).
  4. **Editor templates.** Postgres and SQL Server register a "Select Top 100" tree action (`registerTreeActionTemplate`), a Describe symbol action (`registerSymbolActionTemplate`) and a "PostgreSQL Database" when-expression template (`registerWhenExpressionTemplates`). Only their contribution types are public. Suggested: these three on `PluginContext`, returning `Disposable`.
     - ✅ **Fixed in core (`9903535`, 2026-11-17):** one registry per feature, decided with the user: `context.jdbcTreeActions.registerTemplate`, `context.symbolActions.registerTemplate`, `context.whenExpressions.registerTemplates` and `.registerVariables`. Variables were added because a plugin's `activeFile.metadata.<plugin id>.*` keys need them for autocompletion. All return a `Disposable`, and every built-in caller uses `context` (PostgreSQL, SQL Server, Payloadbuilder, and the variables of `core.queryengine`, `core.queryengine.jdbc` and the table output). Documented in `DEVELOPMENT-PLUGIN.md` §7.4 and §7.12.2.
     - The MySQL plugin uses them: Select Top 100 Rows and Show Create Statement tree actions, a Describe symbol action, and a "MySQL / MariaDB Database" when-expression template, all removed on `deactivate`. Until core 0.20.0 is published, its `tsconfig.json` maps `@queryeer/api/*` to core's built working tree (`paths`). It is not a `file:` dependency, because npm hoisted that to the repo root and rewrote the lockfile for MongoDB too.
  5. **Query plan toggle.** The Postgres and SQL Server execution-context providers read "Actual plan" from the internal `getQueryViewStateStore`. Needed only for plan support (MySQL's `EXPLAIN ANALYZE`). Suggested: the value passed to the provider, or a read-only accessor.
     - ✅ **Fixed in core (working tree, 2026-11-18), with no new API:** both providers did the same thing (on a normal run with the toggle on, intent `plan.actual` and a plan graph request), and Estimated Plan was already core's for every dialect. So `core.queryengine.jdbc` now applies the toggle for every dialect registered with `supportsQueryPlan`; PostgreSQL's provider is gone, and SQL Server's only adds its plan XML option. A dialect sets `supportsQueryPlan` and implements `JdbcDialect.queryPlanExecutor()` in its backend. That also follows F28's rule: no new engine-specific `PluginContext` member.
     - The MySQL dialect doesn't use it yet: its backend has no `queryPlanExecutor()`. Covered by a core test with an external dialect id.
  6. **Less urgent:** `registerJdbcTreeNodeContributor` (tree icons; internal, not on the context, no callers); a settings `setValue` plus `initJdbcFileBinding` for welcome flows that create a connection (SQLite's .db welcome editor); SQL Server's `getExpressionRuntime` and `getCoreSettingsService` uses.
     - **Moved to F28 (decided 2026-11-18):** not in 0.20.0. Most of it would add JDBC-specific API to `PluginContext`, which F28 avoids until the JDBC family is its own package (Phase 0.4). There, each item shows up as an import that doesn't compile.
- **Plan:** build the MySQL frontend against core's working tree; items 1–3 are needed for its connection form, 4 and 5 for the editor features. Each becomes public API in `@queryeer/api`, and the built-in dialects move to it, which proves it.
- **Items 1–3 fixed in core** (branch `feat/plugin-api-0.20`, 2026-11-17), with the design decided that day: **the form comes from the backend dialect's fields.**
  - `JdbcDialect.connectionSetup()` returns the fields (`JdbcConnectionSetupDefinition`, which the built-in dialects already defined but nothing read). `jdbc.connection.dialects` includes them, and the JDBC settings editor renders the form, stores defaults, and derives validation (required, visible fields) and the subtitle from them. This replaces the hard-coded `host`/`port`/`database`/`filePath` rules (item 2) and the copied CSS (item 3).
  - `context.jdbcDialects.registerDialect({ dialectId, ConnectionForm?, subtitle?, validate?, supportsQueryPlan? })` returns a `Disposable` (item 1), for what the fields cannot describe.
  - Built-in dialects moved: PostgreSQL's hand-written form is deleted (rendered from its fields); SQLite and SQL Server register through `context.jdbcDialects` and keep their forms.
  - The MySQL dialect here has no frontend code: its backend defines the fields (host, port 3306, database, username, password, SSL mode), and `npm run mysql:smoke` checks they reach the frontend.
  - Docs: core's `DEVELOPMENT-PLUGIN.md` §7.12.1.
  - **Follow-up, done 2026-11-19 in core's working tree:** `visibleWhen` takes a list of values per field (Java `Map<String, List<String>>`, TS `Record<string, string[]>`; the frontend also reads a single string). Per-platform options need no API: the backend runs on the user's machine, so `SqlServerConnectionSetup` leaves out Windows Native Authentication elsewhere, and a stored value that is no longer offered still shows in its `SELECT`. SQL Server's hand-written form is deleted; only SQLite (file picker) keeps one. Breaking for dialects compiled against the 0.20.0 snapshot that set `visibleWhen` (none outside core; the MySQL dialect passes `null`).
- **Backend side:** works today. The dialect registers with `JdbcRuntimeService` through the JDBC engine's exports, with a version range on `queryengine.jdbc` (`npm run mysql:smoke`).
- **Also:** the SQL parser has no MySQL grammar (`sqlGrammarId` falls back to `postgres`). Not blocking; completion and highlighting are approximate.

### F27 (P1): External JDBC drivers cannot be managed
- **Need:** a dialect never bundles its driver. It registers it with `context.jdbcDrivers.registerDriver(...)` (public since 0.19), and core downloads it into `libShared`.
- **Host internally:** the main process (`main/jdbc-drivers/jdbc-driver-artifact-service.ts`) manages only the contributions in its hardcoded `TRUSTED_CONTRIBUTIONS` (PostgreSQL, SQL Server, SQLite). Another plugin's driver is listed, but check, install, update, remove and restore are refused ("Automatic management is not available for this contribution").
- **Also hardcoded:** the runner's `SharedLibraryLoader.KNOWN_JDBC_DRIVERS` (used to pick the newest of several versions of a driver in `libShared`), and the SQL Server DLL names for native companions.
- **Decided (2026-11-17):** core manages any registered driver. Before its first install, a dialog shows the Maven coordinates, the licence or download page and the owning plugin, and the user confirms.
- **Fixed in core (`feat/plugin-api-0.20`, `bc6f890`):**
  - `TRUSTED_CONTRIBUTIONS` is now `BUILTIN_CONTRIBUTIONS`: approved without asking, metadata still canonical. Any other contribution has `JdbcDriverStatus.approvalRequired: true` until the user approves it.
  - The approval dialog uses `core.dialog` (`plugins/core.queryengine.jdbc/jdbc-driver-approval.ts`). On confirm the renderer calls the new `appShell.approveJdbcDriver`, and the main process records the approval; install and update refuse an unapproved driver. A native main-process dialog was tried first and dropped: renderer code can already reach main through `window.appShell` (`file:write`, `plugins:install-from-zip`), so it bought no real boundary and looked unlike the rest of the app.
  - Approvals are stored in `jdbc-drivers.json` with the declaration as approved; changing what is downloaded asks again.
  - The runner gets the built-in and approved driver classes as `-Dqueryeer.jdbc.driverClasses`; `KNOWN_JDBC_DRIVERS` is gone.
  - Native companions are named and recognised from the archive entry's file name template; the SQL Server DLL regexes are gone (and with them the pre-2019 `sqljdbc_auth.dll` name).
  - After review, core also refuses a contribution that would clash with a managed one: a built-in's plugin ID with other coordinates, a driver class another managed driver already uses (decided 2026-11-17: refuse the second rather than share one provider), or overlapping companion file names.
- **Exit check (2026-11-17, by hand):** with the MySQL plugin installed from its zip, its frontend (`plugins/mysql/frontend`) registered MariaDB Connector/J, the user approved and installed it from JDBC Drivers, the backend loaded it after a restart, and queries ran against MariaDB 11.8. No jar was copied by hand. Update and remove were covered by the unit tests only.
- **Found on the way:** a dialect's saved schema snapshots aren't re-crawled when the dialect plugin is updated. After the MySQL tree fix, the database selector kept showing the old `def` snapshot until a manual refresh in Schema Cache.
- **Details:** [`specs/v1-milestone.md`](specs/v1-milestone.md) 0.3.

### F28 (P1): Engine-specific API lives in `@queryeer/api`
- **Need:** a JDBC dialect or payloadbuilder catalog compiles against its engine's API and finds the engine through a declared dependency, as on the backend (`backend.exports`). Then the JDBC and payloadbuilder plugins can leave core and release their API on their own schedule.
- **Today:** core's `PluginContext` and `@queryeer/api` carry them:
  - `PluginContext.jdbcDialects`, `jdbcDrivers`, `jdbcTreeContextMenu`, `jdbcTreeActions` (added in 0.20.0 by F26 item 4), `payloadbuilderCatalog`
  - `queryengine/Jdbc*.ts`, `queryengine/PayloadbuilderCatalogExtension.ts`, `settings/TreeAction*.ts`
  - `JdbcEngineState`, `PayloadbuilderEngineState` and the `JdbcSchema*` / `JdbcConnectionSession*` types in `backend/Types.ts`
- **Stays in core:** `context.symbolActions` and `context.whenExpressions` (every engine uses them), and the driver methods on `appShell` (the main process owns `libShared`, and drivers are process-wide; [`specs/v1-milestone.md`](specs/v1-milestone.md) §5).
- **Also covers F26 item 6:** the tree-node icon contributor, settings `setValue` plus `initJdbcFileBinding` for welcome flows that create a connection, and SQL Server's `getExpressionRuntime` and `getCoreSettingsService` uses.
  - **Welcome flows, until then (2026-11-24):** core 0.24 documents the connections setting `core.queryengine.jdbc.connections` as a contract (DEVELOPMENT-PLUGIN.md §7.12.1). The SQLite plugin's database-file screen creates a connection with `context.settings.setValue` and binds the query file with `fileMediator.bindEngine`, both already public, so it builds against `@queryeer/api` 0.23 and can be bundled in 0.24. It moves to `@queryeer/jdbc-api` with the split.
- **Was blocked by:** a public plugin-to-plugin service API in the frontend plugin context. Without it, split packages would only move type files: the objects would still come from core's `PluginContext`. Done for 0.27, see below.
- **How it is found (decided 2026-11-18):** the JDBC and payloadbuilder frontends first become their own workspace packages in core, compiled against `@queryeer/api` and their engine's API package alone. Every import that no longer compiles is recorded here. See [`specs/v1-milestone.md`](specs/v1-milestone.md) Phase 0.4.
- **Suggested fix (Phase 0.4):**
  - the plugin-to-plugin service API in `@queryeer/api`
  - types-only `@queryeer/jdbc-api` and `@queryeer/payloadbuilder-api`, released with their plugins (npm scope decided 2026-11-18, [`specs/v1-milestone.md`](specs/v1-milestone.md) §5 rule 6)
  - the `PluginContext` members above deprecated, then removed per the deprecation policy
- **Done in 0.24:** `@queryeer/jdbc-api` and `@queryeer/payloadbuilder-api` are published with each Queryeer release, versioned with `@queryeer/api` (their trusted publishers were validated by the 0.24 publish). For now they re-export the types from `@queryeer/api`, so a plugin's imports stay the same when the definitions move. The dialects and catalogs here don't use them yet: they still import from `@queryeer/api`, which works until the definitions move, and switch with their next release. When the packages move to this repository, their version continues above core's, and `repository.url` changes for npm provenance.
- **Done for 0.27 (core's `feature/api-0.27.0`, 2026-12-07), design in core's `documentation/PLUGIN_SERVICES_SPEC.md`:**
  - `context.services.provide(key, create)`, `get(key)` and `require(key)`. A service is found only through a declared dependency, and `create(consumer)` runs once per consuming plugin. Keys are strings (`serviceKey<T>(id)`), so they match across bundles.
  - `JDBC_SERVICE` (`dialects`, `treeActions`, `treeContextMenu`, and since 2026-12-14 `connections`) from `core.queryengine.jdbc`, and `PAYLOADBUILDER_SERVICE` (`catalogs`) from `core.queryengine.payloadbuilder`, re-exported by `@queryeer/jdbc-api` and `@queryeer/payloadbuilder-api`.
  - `context.jdbcDialects`, `jdbcTreeActions`, `jdbcTreeContextMenu` and `payloadbuilderCatalog` are deprecated and work on the same registries; see the deprecation plan below.
  - **`context.jdbcDrivers` stays in core (decided 2026-12-06).** Drivers are process-wide, and approvals belong to the plugin that registers a driver.
- **Steps 2 and 3, done for 0.27 (2026-12-14):** core's JDBC frontend (`plugins/core.queryengine.jdbc`) and payloadbuilder frontends (`plugins/core.queryengine.payloadbuilder` with its filesystem, http and JDBC catalog folders) import only npm packages, `@queryeer/*` and their own folders. They didn't become workspace packages: core's lint rule `queryeer/package-boundary` (`eslint/package-boundaries.json`) enforces the same boundary, and its list of exceptions is empty for both. What it took, all public now:
  - driver management moved to core: `context.jdbcDrivers` has driver states, `offerInstall`, `installDriver`, `restartBackend` and `openDriverSettings`;
  - query plans per engine: `queryEngines.registerQueryPlanSupport`, with the plan commands renamed to `core.queryengine.showEstimatedPlan` and `core.queryengine.toggleActualPlan`;
  - `backend.getState` and `onStateChanged`, `quickcommand.open`, `queryEngines.execute` with `outputId`, `format`, `engineId` and `engineState`, `executeAndCollect` and `getOutputs`;
  - the command context (`commands.getContext`, `onContextChanged`, `createContextScope`) and `expressions.evaluateWhen` and `renderTemplate`;
  - `components.WhenExpressionEditor`, `InlineCodeEditor`, `ContextMenu` and `GraphHandle`, `graphs.setGraph`, and `context.log`;
  - `tableActions.registerTemplate`, and `JDBC_SERVICE.connections` (`list()` without credentials, `listDatabases(connectionId)`) for payloadbuilder's JDBC catalog;
  - removed rather than made public: flow's JDBC and payloadbuilder node types, and with them `flowMappingFields` on a catalog contribution (flow is to be reworked, core's `documentation/CORE_FLOW_V2_DIRECTION.md`).
- **Why the type definitions haven't moved yet:** the deprecated members are typed with the engine registries, so `@queryeer/api` has to define those types while `PluginContext` has them. Moving the types first would make `@queryeer/api` and the engine packages depend on each other. The packages re-export the types, so a plugin's imports don't change when they move.
- **Deprecation plan (decided 2026-12-16, core's `documentation/PLUGIN_SERVICES_SPEC.md`):**
  1. 0.27: the four members are deprecated and still work.
  2. After 0.27: MySQL, PostgreSQL and SQL Server (`jdbcDialects`, `jdbcTreeActions`, `jdbcTreeContextMenu`) and Elasticsearch, Kafka and MongoDB (`payloadbuilderCatalog`) switch to the services and need Queryeer 0.27, in the same releases as #26–#30.
  3. The release that moves the engines here takes the members off the `PluginContext` type and moves the type definitions into `@queryeer/jdbc-api` and `@queryeer/payloadbuilder-api`. Core still provides the members at runtime, with a warning in the log, so a plugin built against an older API keeps working.
  4. Removing them at runtime: a later release, 1.0 at the latest.
- **Left:**
  - This repository's plugins switch to the services (step 2 above).
  - The move (step 4 of the spec), with the API artifacts still published from core at first.
  - Core's own code still knows JDBC by name, through settings and metadata ids rather than imports: Explorer colours files by `core.queryengine.jdbc.connections`, and SQL completion and `symbol-action-invoke` read the file metadata `core.queryengine.jdbc.database`. These keep working as long as the moved plugin keeps those ids.
- **Until then:** no new engine-specific members on `PluginContext`; each one is another change plugin authors make twice.

### F30 (P2): `BackendNotReadyError` can't be recognised from a plugin
- **Behaviour:** `context.backend.invoke` rejects with `BackendNotReadyError` while Queryeer's backend starts. A plugin bundles its own copy of `@queryeer/api`, so `instanceof` is false for Queryeer's class, and the error had no `name` or `code` to check instead.
- **Workaround here:** MongoDB's `mongoMetadata.ts` matched the message text ("Backend is not up and running yet") to retry a view's first load while Queryeer starts.
- **Fixed in core for 0.26 (on `feature/api-0.26.0`):** the error has `code` `BACKEND_NOT_READY` (as `PluginBackendError.code`) and `name`, and `@queryeer/api/backend` exports `isBackendNotReadyError(error)`, which reads the code. MongoDB uses it; its message check is gone. Left open: a `context.backend.whenReady()`, so views don't each retry.

## Backend (`backend-api` / protocol)

### B1 (P1): File session not updated on rebind
- **Behaviour:** `FileMediator.bindEngine` opens the backend file session only on the first bind (`core/plugin-runtime/FileMediator.ts`). Rebinding a file to another connection never reaches `FileSessionHandler`, so `FileSession.connectionId` goes stale.
- **Workaround here:** like JDBC, the connection travels in `engineState.connectionId` on every execution, and the file session is only a fallback.
- **Suggestion:** notify handlers on rebind, e.g. `onRebind(session)` or a close and reopen.

### B2 (P2): Columns fixed when a result set starts
- **Behaviour:** `resultSetStart` fixes the columns, and `chunkRows` rows are positional (`BACKEND_PROTOCOL.md` §6.1a). Schemaless engines (MongoDB, Elasticsearch) cannot add columns that first appear in later batches.
- **Workaround here:** a trailing `$extra` JSON column.
- **Suggestion:** a protocol event that appends columns to an open result set. This is the "C9" item from the core review.

### B3 (P2): No warning severity
- **Behaviour:** `OutputEvent` severity is `INFO` or `ERROR` only.
- **Where a warning fits:** results capped, a `$extra` column added, a best-effort `killOp` that failed.
- **Suggestion:** add `WARNING`.

### B4 (P3): Runner needs the core repo as working directory
- **Behaviour:** `BackendRunnerApp` finds builtin plugins relative to the working directory (`./plugins/builtin`), so a standalone run (tests, tools) has to use the core repo as `cwd`.
- **Workaround here:** `plugins/mongodb/scripts/smoke-backend.mjs` does that.
- **Suggestion:** a `-Dqueryeer.builtins.dir` system property, or resolve relative to the runner jar.

### B5 (P2): Plugin catalogs get no SQL editor services
- **Behaviour:** Queryeer's built-in payloadbuilder catalogs offer table and column completion and hover through `PayloadbuilderSystemTableSqlEditorServices`, which reads a catalog's system tables (`sys#tables`, `sys#columns`). The class is internal to `queryengine.payloadbuilder` and not exported, so a plugin's catalog can only return `PayloadbuilderCatalogSqlEditorServices.NONE`.
- **Impact:** MongoDB's `mongodb` catalog, which replaces the built-in one, has no completion in payloadbuilder files, which the built-in had.
- **Suggestion (core 0.22):** expose the generic implementation through the exported API, e.g. a `systemTableEditorServices()` on `PayloadbuilderCatalogProviderRegistry`, and use it in `PayloadbuilderMongoCatalogProvider.editorServices()`.
- **Fixed in core (2026-11-21, for 0.22, `249cc94c`):** the class moved into the exported foundation package, package-private, reached through the static `PayloadbuilderCatalogSqlEditorServices.systemTables()`; the built-in catalogs use it too. The plugin returns it from `editorServices()` once it needs Queryeer 0.22: the method runs while editing, not at activation, so on 0.21 the class would be missing then.
- **Also in 0.22:** `buildCatalogPatch` reports changed input properties by default (it reported nothing, which is why the plugin overrides it), and `DependencyExtension.whenDependencyActive` logs failures instead of throwing them.

### B6 (P1): The metadata cache records usage of any path
- **Behaviour:** `MetadataCache.recordUsage` (and the `metadata.usage` action) stored usage for any path, and a level used for the first time is crawled at once. A name that isn't a collection, a typo in a query or a user name in `usersInfo`, became a level that failed and backed off for days.
- **Workaround here:** MongoDB read the stored root before each use and recorded only names it lists (`MongoMetadataCrawler.recordUsage`). Every plugin whose users type names would need the same.
- **Fixed in core for 0.26 (on `feature/api-0.26.0`):** a use is ignored when the cache knows the path isn't a level: a stored node that isn't crawlable, a name missing from a complete (not truncated) crawl of the level that would list it, or any level before the connection's first root crawl. An ignored use isn't throttled, so the first use after the crawl that lists it counts. A level below one never crawled (a table under a database not expanded yet) still counts. A first expand (`metadata.snapshot` with `crawlIfMissing`) follows the same rule. MongoDB passes names as they are now.

### B7 (P2): A level's status doesn't say whether its own crawl failed
- **Behaviour:** `MetadataLevelStatus.state` is outranked by the connection's state: a paused connection or an unhealthy root shows as `paused` or `unhealthy` on every level, whether the level's own last crawl failed or not. A locked vault isn't counted as a failure.
- **Workaround here:** MongoDB read `consecutiveFailures > 0` with `lastError`, and `state === "vaultLocked"` separately.
- **Fixed in core for 0.26 (on `feature/api-0.26.0`):** `lastCrawl` on the status (`MetadataCrawlOutcome`): `none`, `succeeded`, `failed` or `vaultLocked`, whatever the state. MongoDB reads it.

### B8 (P3): `metadata.refresh` has no depth
- **Behaviour:** `metadata.refresh` with `wait` answers with the level alone, so a view showing two levels deep calls `metadata.snapshot` again for its depth.
- **Workaround here:** MongoDB's `loadLevel` reads the snapshot after each refresh.
- **Suggestion:** a `depth` on `MetadataRefreshPayload`, as `MetadataSnapshotPayload` has.

### B9 (P2): No partial failure inside a level
- **Behaviour:** a crawl either stores its level or fails as a whole. Part of a level can fail on its own: a database whose collections the user can't list, a collection whose field sample timed out while its indexes were read.
- **Workaround here:** MongoDB sets an `error` attribute on the node and its own views show it. Queryeer's Metadata panel and `status` don't know about it.
- **Suggestion:** a reserved `error` attribute the panel shows on the node, or say in the spec that partial failures are the plugin's.

### B10 (P3): Browsing counts as much usage as a query
- **Behaviour:** core throttles a level's usage to once per 30 s, and each counted use adds 0.3 to its score. Opening and closing a folder in a tree would make a collection hot in a few clicks.
- **Workaround here:** MongoDB's explorer reports browsing at most every 10 minutes per collection (`noteBrowsed`).
- **Suggestion:** if other plugins do the same, a weaker kind of use (browsing, completion) with a smaller increment in core.

### P1 (P3): Payloadbuilder's Mongo catalog can't trust invalid certificates
- **Behaviour:** payloadbuilder's `MongoCatalog` builds its own client from a connection string. Trusting invalid TLS certificates needs an `SSLContext` in the Java driver, which a connection string can't express, so a MongoDB connection with "Allow invalid certificates" can't serve the catalog.
- **Fixed (payloadbuilder 1.16.0):** catalog property `MongoCatalog.TLS_ALLOW_INVALID_CERTIFICATES_KEY`, which `MongoClientHolder` turns into a trust-all `SSLContext` (part of the client cache key, never turning TLS on by itself). `PayloadbuilderMongoCatalogProvider` sets it for a TLS connection that allows invalid certificates, as the plugin's own client does. The plugin bundles the 1.16 catalog; its `payloadbuilder-api` comes from Queryeer and changed only in javadoc since 1.15, so Queryeer 0.21 (which ships 1.15) is fine.

## Developer experience

How plugin development works today, from the Queryeer Desktop code (`DEVELOPMENT-PLUGIN.md` §8.1.1, §10.5):
- External plugins load once at startup, with no file watching.
- Frontend changes are picked up by **Reload Window**, which re-runs bootstrap and re-imports the external modules.
- Backend changes need a full app restart.

This repo's `npm run mongodb:dev` (`shared/scripts/dev-frontend.mjs`) narrows the frontend loop to "save, then Reload Window". The items below would close the rest of the gap.

### D1 (P1): Developer plugin folders
- **Today:** plugins are discovered only in the managed plugins directory (`%APPDATA%\queryeer-desktop\plugins`). A developer copies build output there, or links it.
- **Links break in dev mode:** in dev mode (`npm run dev`), Vite serves external modules through `/@fs/`. It resolves the real path of a junction or symlink, which falls outside `server.fs.allow` (§8.1.1), so linking a plugin's `dist/` folder into the plugins directory fails there.
- **Suggestion:** a setting or launch flag (e.g. `QUERYEER_DEV_PLUGIN_DIRS`) listing plugin folders to load in place. Add those folders to Vite's `fs.allow` in dev mode and to the backend's plugin discovery.
- **Fixed in core (working tree, 2026-11-19):** the environment variable `QUERYEER_DEV_PLUGINS` lists plugin folders, separated like `PATH`. An environment variable, not a setting, because the dev server's `fs.allow` is read when Vite starts.
  - The frontend is imported from the folder. The backend loads a copy made before each backend start (`-Dqueryeer.plugins.devDirs`), so the build output stays writable on Windows (D3, for these folders only).
  - A developer folder replaces an installed plugin with the same `plugin.json` id, both halves, and is always enabled. Ids starting with `core.` or `queryengine.` (the built-in plugins) are refused on both sides.
  - Tools → Plugins lists the folders. Safe mode skips them.

### D2 (P1): Public "Restart backend" command
- **Today:** backend plugin jars load once per JVM, and a window reload does not restart the backend, so every backend change needs a full app restart.
- **Internal today:** core already restarts the backend internally for JDBC driver changes (`appShell.restartBackendForJdbcDrivers`).
- **Suggestion:** a public command, e.g. `core.backend.restart`, that restarts the JVM and re-runs plugin discovery. For external plugins it should come with a frontend window reload, so both halves of a plugin are always the same version.
- **Fixed in core (working tree, 2026-11-19):** the command `core.backend.restartAndReload` (Tools → Dev → Restart Backend and Reload, the command palette, and the status bar while developer plugin folders are set; named apart from the JDBC drivers' "Restart backend", which restarts only the backend). It restarts the backend, which also applies pending driver changes and copies the developer folders again, then reloads the window. It is refused while queries run, with a notification.

### D3 (P2): Jar locking on Windows
- **Today:** the backend loads plugin jars in place (`URLClassLoader` over `<plugins>/<id>/lib/*.jar`). On Windows those files stay locked while Queryeer runs. Rebuilding or recopying a plugin into its installed folder fails until the app exits. The installer already has to defer upgrades to restart because of this.
- **Suggestion:** copy each external plugin's jars to a per-run temporary directory before loading ("shadow copy"). Then the installed folder stays writable, and D2 can pick up new jars.

### D4 (P2): Watch mode for external plugins
- **Today:** nothing notices when an external plugin's files change.
- **Suggestion:** in dev mode (or behind a setting), have the main process watch developer plugin folders (D1) and:
  - reload the window when a frontend bundle changes
  - offer a backend restart (D2) when `lib/*.jar` changes

  Together with `esbuild --watch` on the plugin side, that is hot reload for external plugins in practice.
- **Partly covered (2026-11-19):** under core's `npm run dev`, Vite serves developer folders' frontends and reloads the window when one changes; the packaged app doesn't. A jar watcher with a restart toast was judged not worth it for 0.20.0. Instead, while developer folders are set, Restart Backend and Reload is also in the status bar. It's a reload of the whole window, not hot module replacement.
