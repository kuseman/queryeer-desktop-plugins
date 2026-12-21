# Queryeer Payloadbuilder Query Engine Plugin

Queries and joins data from several sources with [payloadbuilder](https://github.com/kuseman/payloadbuilder)'s SQL. Plugin id `queryengine.payloadbuilder`; it depends on `queryengine.sql.parser`. Copied from Queryeer at kuseman/queryeer-desktop@d50bda14, where it was a built-in plugin until 0.28 (ENGINE_MOVE_SPEC.md in Queryeer's documentation).

## What it adds

- **The payloadbuilder engine** for `.plbsql` files, with catalogs, environments, completion and query plans.
- **Its own catalogs:** `filesystem` and `http` (until 0.28 the built-in plugins `core.queryengine.payloadbuilder.filesystem` and `.http`). Other catalogs come from plugins: `jdbc` from the JDBC plugin, and Elasticsearch, Kafka and MongoDB from theirs.
- **The payloadbuilder service** (`PAYLOADBUILDER_SERVICE`) for catalog plugins. Its types are in `@queryeer/payloadbuilder-api` ([`api/`](api)), and the backend's in the payloadbuilder foundation ([`foundation/`](foundation), `backend-lib-queryengine-payloadbuilder-foundation`), which the plugin bundles and exports together with payloadbuilder's own API (`se.kuseman.payloadbuilder.api.`). Both are published with the plugin's version when they changed.

## Building

From the repository root (requires Java 25 and Node 20+):

| Command | Does |
|---|---|
| `npm run payloadbuilder:test` | Builds the API package, runs the frontend typecheck and tests, then the backend tests |
| `npm run payloadbuilder:package` | Builds the backend and the frontend, then assembles and verifies `dist/queryengine.payloadbuilder-<version>.zip`, its `.sha256`, and the unpacked folder |
| `npm run payloadbuilder:dev` | Frontend watch mode into the unpacked folder. Run `payloadbuilder:package` once first |

- **Not released yet.** It builds against Queryeer 0.28.0-SNAPSHOT (`queryeer.backend.version` in the poms), and its frontend needs `@queryeer/api` 0.28, which isn't on npm: link core's package with `node shared/scripts/link-core-api.mjs <core>/queryeer-desktop/packages/api` after `npm install` (build it first with `npm run build:api` in core). It is released only once Queryeer 0.28.0's libraries are published.
- **The engine's tests run the `jdbc` catalog** through the JDBC plugin, a test dependency (ENGINE_MOVE_SPEC D9: those tests are to move to the JDBC plugin).
- **The payloadbuilder version** (1.19.0) is `payloadbuilder.version` in the poms.
