# Queryeer Kafka Plugin

Kafka connections for Queryeer Desktop, and payloadbuilder's `kafka` catalog over them. Plugin id `com.queryeer.kafka`. Needs Queryeer 0.29, where payloadbuilder is a plugin (`queryengine.payloadbuilder` 0.28.0 or later); 0.3.0 runs on 0.27: 0.23 for its own backend actions (`context.actions()` / `context.backend.invoke`), 0.26 for its entry on the welcome page, and 0.27 for payloadbuilder's catalog service (`PAYLOADBUILDER_SERVICE`).

## What it adds

- **Connections** in Settings → Query Engine → Kafka (also the command **Manage Kafka Connections**):
  - bootstrap servers, security protocol (`PLAINTEXT`, `SSL`, `SASL_PLAINTEXT`, `SASL_SSL`) and an optional schema registry URL;
  - SASL `PLAIN`, `SCRAM-SHA-256` and `SCRAM-SHA-512` with a username and a password; the plugin builds the JAAS configuration;
  - SASL `OAUTHBEARER` and `GSSAPI` with a whole JAAS configuration (optional for GSSAPI, which may be set up for the JVM);
  - passwords and JAAS configurations are kept in the Queryeer vault, never in settings;
  - **Test connection** asks the cluster for its id and brokers, also for a connection that isn't saved yet.
- **"Add a Kafka Connection..."** in the welcome page's Connect section (Queryeer 0.26) while there are no connections; it opens the connection settings.
- **The `kafka` payloadbuilder catalog**, which needs payloadbuilder installed (a required dependency until the plugin has features of its own beside the catalog). It replaces Queryeer's built-in one (since Queryeer 0.24 it is the only one), so files that use the `kafka` catalog keep working after picking one of the plugin's connections. Its table options, such as `mode`, `start` and `format` in `WITH (...)`, are completed with their values and hovered (Queryeer 0.27, payloadbuilder 1.19).
  - The catalog panel picks the connection and, optionally, a topic. **Reload topics** lists the cluster's topics.
  - Tables: `kafka#topic.<name>` (or `kafka#topic` with the panel's topic), `kafka#metadata.topics`, `kafka#metadata.partitions` and the other tables of payloadbuilder's kafka catalog.
  - Table completion and hover come from the catalog's system tables.
- **Backend actions** of the plugin itself, not of payloadbuilder: `topics.list` and `connection.test`. They work without payloadbuilder, so a later Kafka browser can use them.

Connections start fresh: Queryeer's built-in Kafka connections (`core.queryengine.payloadbuilder.kafka.connections`) aren't migrated.

## Not yet

- A Kafka browser (topics, consumer groups, messages) without payloadbuilder.
- SSL trust and key stores; TLS uses the JVM's default trust store.
- Schema registry credentials.

## Building

From the repository root (requires Java 25, Node 20+, and Docker for the Testcontainers tests):

| Command | Does |
|---|---|
| `npm install` | Installs the packaging tooling and the frontend workspaces, including `@queryeer/api` from npm |
| `npm run kafka:test` | Runs the frontend typecheck and tests, then the backend tests (unit tests, and a Kafka container for the actions and a payloadbuilder query through the catalog) |
| `npm run kafka:package` | Builds the backend and the frontend, then assembles and verifies `dist/com.queryeer.kafka-<version>.zip`, its `.sha256`, and the unpacked folder `dist/com.queryeer.kafka-<version>/` |
| `npm run kafka:dev` | Frontend watch mode: rebuilds on save into the unpacked folder. Run `kafka:package` once first |

- **Versions it builds against:** `backend-api` and the payloadbuilder foundation 0.28.0 (its own `queryeer.backend.version` in `backend/pom.xml`; in this repository the foundation is the payloadbuilder plugin's module), and its `payloadbuilder.version` (1.19.0) for the bundled `payloadbuilder-catalog-kafka`. A 1.19 catalog needs Queryeer 0.27's payloadbuilder: it reads its table options (`WITH (mode = …)`) through API classes that 0.26 doesn't have.
- **Bundled:** `kafka-clients` (`kafka.clients.version`, the version payloadbuilder's catalog is built with), the catalog and its libraries, and `avro` for Avro and schema-registry topics.
- **`@queryeer/api` 0.28** from npm and the payloadbuilder plugin's `@queryeer/payloadbuilder-api` workspace. The catalog types come from the engine package.
- **The plugin version** lives in `plugin.json`, the `<version>` in `backend/pom.xml` and `frontend/package.json`. `shared/scripts/plugin-version.mjs` checks that they match.
- **Development loop:** as for the [MongoDB plugin](../mongodb/README.md#building), with `QUERYEER_DEV_PLUGINS` pointing at the unpacked folder.
- **A local Kafka to try it on:** `sh plugins/kafka/scripts/local-kafka.sh start`, then `seed` for the topics `orders` (3 partitions, keys and headers), `payments` and `customers`, and a consumer group `billing` part way into `orders`. `status` lists them, `stop` keeps the data, `rm` removes it. Connect with `localhost:9092` and `PLAINTEXT`.
