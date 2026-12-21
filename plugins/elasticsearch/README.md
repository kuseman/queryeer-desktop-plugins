# Queryeer Elasticsearch Plugin

Elasticsearch connections for Queryeer Desktop, and payloadbuilder's `elasticsearch` catalog over them. Plugin id `com.queryeer.elasticsearch`. Needs Queryeer 0.29, where payloadbuilder is a plugin (`queryengine.payloadbuilder` 0.28.0 or later); 0.3.0 runs on 0.27: 0.23 for its own backend actions (`context.actions()` / `context.backend.invoke`) and `settings.copySecrets`, 0.24 for running a query again with the right connection's credentials (below), 0.26 for its entry on the welcome page, and 0.27 for payloadbuilder's catalog service (`PAYLOADBUILDER_SERVICE`).

## What it adds

- **Connections** in Settings → Query Engine → Elasticsearch (also the command **Manage Elasticsearch Connections**):
  - endpoint (`https://host:9200`) and authentication: none, or basic with a username and a password;
  - **Trust certificate**: accepts any server certificate and host name, e.g. a cluster with a self-signed certificate;
  - connect and read timeouts in milliseconds; empty uses payloadbuilder's defaults (500 ms and 15 s);
  - passwords are kept in the Queryeer vault, never in settings;
  - **Test connection** shows the cluster's name and Elasticsearch version, also for a connection that isn't saved yet.
- **"Add an Elasticsearch Connection..."** in the welcome page's Connect section (Queryeer 0.26) while there are no connections; it opens the connection settings.
- **The `elasticsearch` payloadbuilder catalog**, which needs payloadbuilder installed (a required dependency until the plugin has features of its own beside the catalog). It replaces Queryeer's built-in one; since Queryeer 0.24 it is the only one. Its table options, such as `batch_size` in `WITH (...)`, are completed and hovered (Queryeer 0.27, payloadbuilder 1.19).
  - The catalog panel picks the connection and, optionally, an index: free text, so a pattern such as `logs-*` works too. **Reload indices**, or opening the field's list the first time, lists the cluster's aliases, data streams and indices as suggestions, in Queryeer's combobox (0.27), whose list isn't cut off by the panel; hidden ones (`.security`, ...) are left out. A pattern filters them as Elasticsearch would read it, and the field says how many indices it matches. A file whose connection is gone shows "Missing connection" (the id is the tooltip), and one whose connection is disabled shows its name with "(disabled)"; either stays picked until another is chosen, so a query never runs on a different cluster.
  - Tables: `es#_doc` (with the panel's index) and the other tables and functions of payloadbuilder's es catalog.
  - Table completion and hover come from the catalog's system tables.
  - **A query that sets its own endpoint** (`use es.endpoint = '...'`) runs with the selected connection's credentials. When that endpoint refuses them and it is exactly one other enabled connection's, the query runs once more with that connection, and its output says so; the panel then shows that connection. When the selected connection's own endpoint refuses its credentials, or no connection or several have the endpoint, the query fails with payloadbuilder's "Invalid username/password" error. For a cluster without authentication, `use es.authtype = 'NONE'` in the query also works.
- **Backend actions** of the plugin itself, not of payloadbuilder: `indices.list` and `connection.test`. They use the JDK's HTTP client and work without payloadbuilder.

## Moving from Queryeer's built-in connections

On its first start the plugin copies Queryeer's own Elasticsearch connections (`core.queryengine.payloadbuilder.elasticsearch.connections`) into its settings, once per installation:

- **Connection ids stay the same**, so files that use the `elasticsearch` catalog keep their connection: nothing to pick again.
- **Each password gets its own vault entry.** Editing the plugin's connection never changes Queryeer's, and the copy works while the vault is locked.
- **A password stored as plain text** (only possible by editing the settings JSON by hand) is not copied. That connection is migrated without it; enter the password again.
- Queryeer's own settings are left as they are. Before Queryeer 0.24, uninstalling the plugin brings the built-in catalog back with its connections; edits made after the migration are not synced between the two. Queryeer 0.24 no longer has the built-in catalog, and the plugin still copies its saved connections on the first start.

## Building

From the repository root (requires Java 25, Node 20+, and Docker for the Testcontainers tests):

| Command | Does |
|---|---|
| `npm install` | Installs the packaging tooling and the frontend workspaces, including `@queryeer/api` from npm |
| `npm run elasticsearch:test` | Runs the frontend typecheck and tests, then the backend tests (unit tests, and an Elasticsearch 8 container with HTTPS and basic authentication for the actions and a payloadbuilder query through the catalog) |
| `npm run elasticsearch:package` | Builds the backend and the frontend, then assembles and verifies `dist/com.queryeer.elasticsearch-<version>.zip`, its `.sha256`, and the unpacked folder `dist/com.queryeer.elasticsearch-<version>/` |
| `npm run elasticsearch:dev` | Frontend watch mode: rebuilds on save into the unpacked folder. Run `elasticsearch:package` once first |

- **Versions it builds against:** `backend-api` and the payloadbuilder foundation 0.28.0 (its own `queryeer.backend.version` in `backend/pom.xml`; in this repository the foundation is the payloadbuilder plugin's module), and its `payloadbuilder.version` (1.19.0) for the bundled `payloadbuilder-catalog-es`. A 1.19 catalog needs Queryeer 0.27's payloadbuilder: it reads its table options (`WITH (batch_size = …)`) through API classes that 0.26 doesn't have.
- **Bundled:** the catalog and its libraries (httpclient5, Jackson, mustache). The plugin's own actions read Elasticsearch's answers with that Jackson.
- **`@queryeer/api` 0.28** from npm and the payloadbuilder plugin's `@queryeer/payloadbuilder-api` workspace. The catalog types come from the engine package.
- **The plugin version** lives in `plugin.json`, the `<version>` in `backend/pom.xml` and `frontend/package.json`. `shared/scripts/plugin-version.mjs` checks that they match.
- **Development loop:** as for the [MongoDB plugin](../mongodb/README.md#building), with `QUERYEER_DEV_PLUGINS` pointing at the unpacked folder.
