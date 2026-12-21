# Queryeer JDBC Query Engine Plugin

Queries SQL databases over JDBC. Plugin id `queryengine.jdbc`; it depends on `queryengine.sql.parser`, and optionally on `queryengine.payloadbuilder`. Copied from Queryeer at kuseman/queryeer-desktop@d50bda14, where it was a built-in plugin until 0.28 (ENGINE_MOVE_SPEC.md in Queryeer's documentation).

## What it adds

- **The JDBC engine** for `.sql` files: connections, sessions, query plans through the dialects, completion and hover from the database schema.
- **The database tree,** schema diagrams, and tree actions and context menus that dialects extend.
- **The JDBC service** (`JDBC_SERVICE`) for dialect plugins: dialects, tree actions, the tree's context menu and the connections. Its types are in `@queryeer/jdbc-api` ([`api/`](api)), and the backend's in the JDBC foundation ([`foundation/`](foundation), `backend-lib-queryengine-jdbc-foundation`), which the plugin bundles and exports. Both are published with the plugin's version when they changed.
- **Payloadbuilder's `jdbc` catalog,** over these connections, when payloadbuilder is installed (until 0.28 the built-in plugin `queryengine.payloadbuilder.jdbc`). The backend starts it through `DependencyExtension.whenDependencyActive`, the frontend registers its settings panel with `PAYLOADBUILDER_SERVICE`.
- **Drivers** are never bundled: dialect plugins register them, and Queryeer's driver service downloads them into `libShared/`. H2 in `lib/` is the engine's own schema cache, not a driver for connections.

## Building

From the repository root (requires Java 25 and Node 20+):

| Command | Does |
|---|---|
| `npm install` | Installs the frontend workspaces, including `@queryeer/jdbc-api` and `@queryeer/payloadbuilder-api` from this repository |
| `npm run jdbc:test` | Builds the API packages, runs the frontend typecheck and tests, then the backend tests |
| `npm run jdbc:package` | Builds the backend and the frontend, then assembles and verifies `dist/queryengine.jdbc-<version>.zip`, its `.sha256`, and the unpacked folder |
| `npm run jdbc:dev` | Frontend watch mode into the unpacked folder. Run `jdbc:package` once first |

- **Not released yet.** It builds against Queryeer 0.28.0-SNAPSHOT (`queryeer.backend.version` in the poms), and its frontend needs `@queryeer/api` 0.28, which isn't on npm: link core's package with `node shared/scripts/link-core-api.mjs <core>/queryeer-desktop/packages/api` after `npm install` (build it first with `npm run build:api` in core). It is released only once Queryeer 0.28.0's libraries are published.
- **Settings carry over** from Queryeer's built-in engine: the settings module id stays `core.queryengine.jdbc`, and `protocol-fixtures/connection-settings.json` is the settings file the tests read.
