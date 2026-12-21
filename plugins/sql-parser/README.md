# Queryeer SQL Parser Plugin

Tree-sitter based SQL parsing for Queryeer Desktop's query engines. Plugin id `queryengine.sql.parser`, backend only. Copied from Queryeer at kuseman/queryeer-desktop@d50bda14, where it was a built-in plugin until 0.28 (ENGINE_MOVE_SPEC.md in Queryeer's documentation).

## What it adds

- **The SQL parser library** (`com.queryeer.backend:backend-lib-queryengine-sql-parser`), exported to the plugins that depend on it: the JDBC and payloadbuilder engines, and dialects such as PostgreSQL (statement splitting).
- **tree-sitter,** bundled in `lib/`. It's JNI with the native library in its jar, and a native library loads in one class loader only, so this plugin is the only one that bundles it: the others use the parser through this plugin's exports.
- The library is also published to Maven Central with the plugin's version, for plugins to compile against (`provided` scope). Its tree-sitter dependencies are optional, so plugins don't inherit them.

## Building

From the repository root (requires Java 25):

| Command | Does |
|---|---|
| `npm run sql-parser:test` | Runs the tests |
| `npm run sql-parser:package` | Builds and assembles `dist/queryengine.sql.parser-<version>.zip` and its `.sha256`, and verifies them |

- Owned and released with the JDBC plugin (ENGINE_MOVE_SPEC D8), with a version of its own: an unchanged parser isn't released.
- **Not released yet.** It builds against Queryeer 0.28.0-SNAPSHOT (`queryeer.backend.version` in `backend/pom.xml`), and is released only once Queryeer 0.28.0's libraries are published.
