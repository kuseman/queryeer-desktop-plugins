# Queryeer PostgreSQL Plugin

A PostgreSQL dialect for Queryeer Desktop's built-in JDBC query engine, moved out of Queryeer's core. Plugin id `com.queryeer.jdbc.postgres`; it depends on `queryengine.jdbc` 0.28.0 or later (the JDBC Query Engine plugin, so Queryeer 0.29 or later), whose JDBC service (`JDBC_SERVICE`) it registers its dialect and tree actions with (0.24.0 was the first Queryeer without a built-in PostgreSQL dialect), and on `queryengine.sql.parser`, which splits a script into statements.

## What it adds

- **Connections** to PostgreSQL servers, in the JDBC engine's connection editor: host, port (5432 by default), database, username, password (stored in the security vault) and SSL mode.
  - The dialect id stays `postgres`, so connections made with Queryeer's built-in dialect keep working.
- **The driver: pgJDBC** (`org.postgresql:postgresql`).
  - It is never bundled: the plugin registers it with `jdbcDrivers`, and Queryeer downloads it from Maven Central after you confirm.
  - Until it is installed, connecting fails with "No suitable driver".
- **Large results stream.** pgJDBC reads a whole result into memory unless autocommit is off and a fetch size is set. Queryeer sets the fetch size, and the plugin turns autocommit off for a query (`SELECT`, `WITH`, `TABLE`, `VALUES`), then commits, or rolls back when it fails or is cancelled, and turns autocommit on again.
  - **Left alone:** a transaction you opened with `BEGIN`, which is never committed for you, and other statements: `VACUUM`, `CREATE INDEX CONCURRENTLY` and the like can't run in a transaction block.
  - **While a result streams,** the session is "idle in transaction" between fetches: `idle_in_transaction_session_timeout` can end one left unread, and a long one holds back `VACUUM`. Its locks last until the last row is read: the rows a `SELECT … FOR UPDATE` locked, and the lock on each table it reads, which makes an `ALTER TABLE`, `TRUNCATE` or `DROP` of that table wait.
- **Query plans:** Estimated Plan and the Actual Plan toggle. The backend runs `EXPLAIN (FORMAT JSON)`, with `ANALYZE` for the actual plan, and returns the plan as a graph that core draws. An error in a plan run points at its line in the file, as a query's does.
- **The database tree:** databases and their schemas, each with tables, views, procedures and triggers; tables and views with their columns and indexes.
- **Templates:** a "Select Top 100 Rows" tree action, a "Describe" symbol action, and a "PostgreSQL Database" when-expression.

## Building

From the repository root (requires Java 25 and Node 20+; the tests that need a server start PostgreSQL in Docker with Testcontainers, and are skipped without Docker):

| Command | Does |
|---|---|
| `npm install` | Installs the packaging tooling and the frontend workspaces, including `@queryeer/api` from npm |
| `npm run postgres:test` | Runs the frontend typecheck and tests, then the backend tests |
| `npm run postgres:package` | Builds the backend and the frontend, then assembles and verifies `dist/com.queryeer.jdbc.postgres-<version>.zip`, its `.sha256`, and the unpacked folder `dist/com.queryeer.jdbc.postgres-<version>/` |
| `npm run postgres:dev` | Frontend watch mode: rebuilds on save into the unpacked folder. Run `postgres:package` once first |

- **Versions it builds against:** `backend-api`, `backend-contract`, and the `provided` JDBC foundation and SQL parser, at 0.28.0 (`queryeer.backend.version` in `backend/pom.xml`; in this repository the foundation and parser are the engine plugins' modules).
- **Jackson 3** (`jackson-databind`) reads `EXPLAIN`'s JSON and is bundled in `lib/`: Queryeer does not offer its own Jackson to plugins. tree-sitter is a test dependency only; at runtime the parser comes from `queryengine.sql.parser`.
- **The plugin version** lives in `plugin.json`, the `<version>` in `backend/pom.xml` and `frontend/package.json`. `shared/scripts/plugin-version.mjs` checks that they match.
- **The changelog** is generated from the commits that touch `plugins/postgres`, as for the [MongoDB plugin](../mongodb/README.md#building), which also describes the development loop with `QUERYEER_DEV_PLUGINS`.
