# Queryeer Desktop Plugins

Verified plugins for [Queryeer Desktop](https://github.com/kuseman/queryeer-desktop), maintained by the Queryeer Desktop owner. Queryeer's installer includes them, and they install and update from Tools → Plugins in Queryeer.

| Plugin | ID | Folder | Status |
|---|---|---|---|
| JDBC Query Engine | `queryengine.jdbc` | [`plugins/jdbc`](plugins/jdbc/README.md) | Released: Queryeer's JDBC engine, moved out of its core (Queryeer 0.29), with payloadbuilder's jdbc catalog |
| Payloadbuilder Query Engine | `queryengine.payloadbuilder` | [`plugins/payloadbuilder`](plugins/payloadbuilder/README.md) | Released: Queryeer's payloadbuilder engine, with its filesystem and http catalogs, moved out of its core (Queryeer 0.29) |
| SQL Parser | `queryengine.sql.parser` | [`plugins/sql-parser`](plugins/sql-parser/README.md) | Released: the engines' SQL parser, moved out of Queryeer's core (Queryeer 0.29) |
| MongoDB | `com.queryeer.mongodb` | [`plugins/mongodb`](plugins/mongodb/README.md) | Released: native MongoDB query engine |
| MySQL and MariaDB | `com.queryeer.jdbc.mysql` | [`plugins/mysql`](plugins/mysql/README.md) | Released: dialect for Queryeer's JDBC engine |
| SQLite | `com.queryeer.jdbc.sqlite` | [`plugins/sqlite`](plugins/sqlite/README.md) | Released: dialect for Queryeer's JDBC engine, moved out of Queryeer's core (Queryeer 0.24) |
| PostgreSQL | `com.queryeer.jdbc.postgres` | [`plugins/postgres`](plugins/postgres/README.md) | Released: dialect with query plans for Queryeer's JDBC engine, moved out of Queryeer's core (Queryeer 0.24) |
| SQL Server | `com.queryeer.jdbc.sqlserver` | [`plugins/sqlserver`](plugins/sqlserver/README.md) | Released: dialect with query plans and Windows authentication for Queryeer's JDBC engine, moved out of Queryeer's core (Queryeer 0.24) |
| Kafka | `com.queryeer.kafka` | [`plugins/kafka`](plugins/kafka/README.md) | Released: connections and the payloadbuilder kafka catalog (Queryeer 0.23) |
| Elasticsearch | `com.queryeer.elasticsearch` | [`plugins/elasticsearch`](plugins/elasticsearch/README.md) | Released: connections and the payloadbuilder elasticsearch catalog, migrated from Queryeer's own (Queryeer 0.23) |

Every released version is listed in the [catalog](specs/plugin-catalog.md), `https://kuseman.github.io/queryeer-desktop-plugins/catalog/list.json`, and on the [Releases](../../releases) page.

Each plugin is built, versioned and released independently. Since 0.24 Queryeer's release bundles plugins from the catalog (since 0.29 the query engines too), and Queryeer discovers verified plugins through it, so users never need to add several repositories.

## Repository and Releases

Verified plugins live in one shared repository:

```text
queryeer-desktop-plugins/
  pom.xml               shared Maven parent; lists every plugin backend as a module
  package.json          npm workspaces (plugins/*/frontend, plugins/*/api) and scripts per plugin (<plugin>:test, :package, :smoke)
  mvnw, .mvn/           Maven wrapper
  plugins/
    jdbc/               the JDBC engine: plugin.json, backend/, frontend/, README, and its published APIs foundation/ (Maven) and api/ (npm)
    payloadbuilder/     the payloadbuilder engine; the same layout as jdbc/
    sql-parser/         the engines' SQL parser, backend only (backend/ is also the published library)
    mongodb/            plugin.json, backend/ (Maven module), frontend/ (npm workspace), README
    mysql/              MySQL and MariaDB dialect for the JDBC engine; same layout
    sqlite/             SQLite dialect for the JDBC engine, moved out of core; same layout
    postgres/           PostgreSQL dialect with query plans for the JDBC engine, moved out of core; same layout
    sqlserver/          SQL Server dialect with query plans and Windows authentication for the JDBC engine, moved out of core; same layout
    kafka/              Kafka connections and the payloadbuilder kafka catalog; same layout
    elasticsearch/      Elasticsearch connections and the payloadbuilder elasticsearch catalog; same layout
  shared/
    schema/             vendored copy of Queryeer's plugin.json v1 schema, and the catalog's schema
    scripts/            packaging, package verification, ZIP writer, Maven runner, changelog, catalog generator
  dist/                 build output (git-ignored)
  .github/CODEOWNERS    per-plugin ownership (planned)
```

Each plugin's README has a **Building** section, for example [MongoDB](plugins/mongodb/README.md#building). The packaging script writes ZIPs that are byte-for-byte reproducible:
- entries are sorted
- timestamps are fixed
- entry names always use forward slashes

The vendored schema in `shared/schema/` must be refreshed whenever Queryeer changes `plugin-schema/plugin.json.schema.v1.json`.

- **Versions:** each plugin is versioned independently, in its own `plugin.json` (SemVer).
- **Ranges on Queryeer:** the plugins here accept every Queryeer from the one they need up to 1.0, e.g. `">=0.20.0 <1.0.0"` on `queryengine.jdbc` and in `frontend.apiVersion`, rather than `^0.20.0`, which would need a plugin release for each core minor version. They are maintained alongside core and run against each new core in development, where ranges aren't enforced anyway. The cost: a core change that breaks a plugin shows as a runtime error rather than a clean skip. So before a core release, build and test the plugins against it (`npm run <plugin>:test` with `queryeer.backend.version` and `@queryeer/api` bumped). Raise the lower bound when a plugin starts using something newer.
- **Tags:** `<short-name>/v<semver>`, e.g. `mongodb/v0.1.0`.
- **Release assets:** `<plugin-id>-<version>.zip` plus `<plugin-id>-<version>.zip.sha256`, e.g. `com.queryeer.mongodb-0.1.0.zip`. Each tag gets its own GitHub Release; prereleases use GitHub's prerelease flag.
- **CI:** one workflow per plugin, filtered by path, so a change under `plugins/mongodb/**` builds and tests only MongoDB ([mongodb.yml](.github/workflows/mongodb.yml), and likewise [sql-parser.yml](.github/workflows/sql-parser.yml), [payloadbuilder.yml](.github/workflows/payloadbuilder.yml), [jdbc.yml](.github/workflows/jdbc.yml), [mysql.yml](.github/workflows/mysql.yml), [sqlite.yml](.github/workflows/sqlite.yml), [postgres.yml](.github/workflows/postgres.yml), [sqlserver.yml](.github/workflows/sqlserver.yml), [kafka.yml](.github/workflows/kafka.yml) and [elasticsearch.yml](.github/workflows/elasticsearch.yml)).
  - **Each holds only its triggers** and calls the shared build, [plugin.yml](.github/workflows/plugin.yml): typecheck, unit tests, Testcontainers tests where the plugin has them (not SQLite), package and verify; the ZIP is uploaded as a build artifact.
  - **Setup is shared** by that build and the release ([setup-build](.github/actions/setup-build/action.yml)): Java, Node, the Maven repository and wrapper caches, and `npm ci`.
  - **A new plugin** gets a copy of one of these workflows with its folder name, a checkbox (an input and its line in `PLUGINS`) in `create-plugin-release.yml`.
  - A release builds only the released plugins (see Releasing below).
  - The plugin API comes from npm (`@queryeer/api`) and Maven Central (`backend-api`, `backend-contract`), so CI needs no Queryeer Desktop checkout.
- **Releasing** works like Queryeer Desktop's, in two steps:
  1. **Create Plugin Release** ([create-plugin-release.yml](.github/workflows/create-plugin-release.yml), run by hand on `master`):
     - you tick one or more plugins and pick one version increment for all of them (minor, patch or major)
     - for each, it sets the version in `plugin.json`, the backend `pom.xml`, the frontend `package.json` and the plugin's published APIs, if any ([plugin-version.mjs](shared/scripts/plugin-version.mjs)), commits `release(<plugin>): v<version>` and tags `<plugin>/v<version>`
     - the engines come first in the form, in dependency order (sql-parser, payloadbuilder, jdbc), and nothing is pushed while a ticked plugin builds against another plugin's API that isn't released (see Published APIs below)
     - it checks every version first, so a tag that already exists stops the run before anything is committed; a ticked plugin with no commits since its last release gets a warning
     - it pushes the commits and the tags, then starts one Release Plugin run for all of them: a round
     - A plugin's first release uses the version already in its `plugin.json`.
     - There is no `-SNAPSHOT` in between releases: the version stays at the last release, and the changelog lists newer commits as the next one. That holds for the published APIs too (decided 2026-12-21); see Published APIs below.
  2. **Release Plugin** ([release-plugin.yml](.github/workflows/release-plugin.yml), started with the round's tags):
     - plans the round ([release-plan.mjs](shared/scripts/release-plan.mjs)): builds the newest tag, whose history holds the other release commits; checks each tag against the committed version
     - tests, packages and verifies each plugin of the round, in parallel
     - publishes the APIs that changed since each plugin's previous release, for the whole round at once: **one Maven Central deployment** (signed, flattened POMs; Sonatype limits deployments, not artifacts) and one npm job (staged, live once a maintainer approves it), as Queryeer Desktop publishes its own
     - then publishes a GitHub Release per plugin with the ZIP, its `.sha256` file, and that version's changelog section as the release notes, and the catalog once
     - It refuses a tag that already has a release.
     - A version like `1.2.0-beta.1` becomes a prerelease.
     - A pushed tag starts nothing. Run by hand with `dry_run`, it does everything but publish, for tags or for plugin folders (their current versions as a round, e.g. `sql-parser payloadbuilder jdbc`), and keeps the ZIPs and notes as run artifacts. Without `dry_run`, it publishes tags that have no release, e.g. a tag pushed by hand.
     - A Maven upload that failed or whose state is unknown is never retried blindly (Central's coordinates are immutable): [recover-maven-release.yml](.github/workflows/recover-maven-release.yml), given the round's tags, follows the original Central deployment, or re-uploads from the release commit when nothing reached Central. Then re-run the failed jobs of the release run: its Maven job finds the APIs on Central, and the GitHub Releases follow.

  The first workflow needs a `RELEASE_TOKEN` secret: `master` is protected, and the release commits' push should run CI (a push made with the default `GITHUB_TOKEN` starts no workflows; its dispatch of Release Plugin does). Publishing the APIs needs the secrets `OSS_SONATYPE_USERNAME`, `OSS_SONATYPE_PASSWORD` (the Central token), `MAVEN_GPG_PRIVATE_KEY` and `MAVEN_GPG_PASSPHRASE`, and `release-plugin.yml` as the npm trusted publisher of each npm API, stage-only.
- **Published APIs:** the engines publish what other plugins build against: `backend-lib-queryengine-sql-parser` (sql-parser), `backend-lib-queryengine-jdbc-foundation` and `@queryeer/jdbc-api` (jdbc), `backend-lib-queryengine-payloadbuilder-foundation` and `@queryeer/payloadbuilder-api` (payloadbuilder). [plugin-apis.mjs](shared/scripts/plugin-apis.mjs) finds them: a Maven module whose `pom.xml` sets `<queryeer.publish>true</queryeer.publish>`, a `package.json` with a `publishConfig` that isn't `private`.
  - **An API carries its plugin's version** and is published only when it has commits since the plugin's previous release (other than release commits). The previous release is the latest tag with a GitHub Release: a tag whose publishing failed got none, so its changes are published by the next release. Published versions have gaps, and a dependent pins one that exists. In a dependent's `pom.xml` that version is a property of its own (`jdbc-foundation.version`, `payloadbuilder-foundation.version`, `sql-parser.version`), not `queryeer.backend.version`, which is Queryeer's.
  - **A dependent is released only against published APIs.** Pinned at the version an API has in this repository, it builds against the repository's copy (Maven reactor, npm workspace), so the release refuses it unless that version was released with a change to the API and the API hasn't changed since. Release the API's plugin first, or pin the last published version.
  - **A plugin pinned to an older npm API** gets it from npm once the API's plugin moves on: Create Plugin Release resolves the lockfile again for each release commit, and stops before pushing when that older version isn't live (approve the staged version first).
  - **The root `pom.xml` is never published:** the `release` profile flattens the APIs' POMs, and refuses `-SNAPSHOT` dependencies in them.
- **Catalog:** after publishing, the release workflow starts [publish-catalog.yml](.github/workflows/publish-catalog.yml), which builds `catalog/list.json` from the GitHub Releases and deploys it to GitHub Pages. The format, the checks and how readers use it are in [specs/plugin-catalog.md](specs/plugin-catalog.md).
- **No "latest release" lookups:** GitHub tracks one latest release per repository, not per plugin, so clients never call `/releases/latest`. They read the catalog.
- **Listing a plugin:** today every catalog entry comes from this repository's releases. Third-party entries, each pointing at a release asset in its own repository, are planned as a reviewed list merged into the catalog.
- **Plugin issues:** they are labelled per plugin.

## GitHub Releases Follow-up

GitHub support belongs in Queryeer Desktop after local packaging has been proven. The intended flow is:

```text
catalog/list.json (verified plugins and their release URLs)
  -> GitHub release asset
  -> Queryeer downloads the ZIP and checks it against the catalog sha256
  -> existing staged ZIP installation pipeline
  -> managed local plugin directory
  -> normal frontend/backend plugin discovery
```

The catalog is the contract between Queryeer and plugin distribution. Queryeer reads only the catalog URL to find plugins and check for updates, and never calls the GitHub release API directly. GitHub hosts the release assets and records where each download came from. The installed plugin runtime should not depend on GitHub and should behave identically whether installed from:

- A local development folder
- A local ZIP
- A ZIP downloaded from a GitHub Release

The release asset conventions and the use of the catalog sha256 are settled above. Before automatic updates are introduced, Queryeer still needs to define:

- semantic-version comparison
- how the version ranges in a catalog entry's `manifest` are checked before offering it (core does not enforce `frontend.apiVersion` yet; 0.24 is proposed to)
- prerelease opt-in policy
- downgrade behaviour
- the catalog's own trust model, such as whether the catalog is signed

