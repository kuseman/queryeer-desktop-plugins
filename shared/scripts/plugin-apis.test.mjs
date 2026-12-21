// node --test shared/scripts/plugin-apis.test.mjs
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, describe, test } from "node:test";
import { changedApis, findApis, previousReleaseTag, readPom, unreleasedPins } from "./plugin-apis.mjs";

const roots = [];
after(() => roots.forEach((root) => rmSync(root, { recursive: true, force: true })));

function pom({ groupId = "com.example", artifactId, version, publish = false, properties = {}, dependencies = [] }) {
  const props = { ...(publish ? { "queryeer.publish": "true" } : {}), ...properties };
  return `<project>
  <!-- <version>9.9.9</version> in a comment is ignored -->
  <parent>
    <groupId>com.example.parent</groupId>
    <artifactId>parent</artifactId>
    <version>0-SNAPSHOT</version>
  </parent>
  <groupId>${groupId}</groupId>
  <artifactId>${artifactId}</artifactId>
  <version>${version}</version>
  <properties>
${Object.entries(props).map(([key, value]) => `    <${key}>${value}</${key}>`).join("\n")}
  </properties>
  <dependencies>
${dependencies
  .map(
    (d) => `    <dependency>
      <groupId>${d.groupId ?? "com.example"}</groupId>
      <artifactId>${d.artifactId}</artifactId>
      <version>${d.version}</version>${d.scope ? `\n      <scope>${d.scope}</scope>` : ""}
    </dependency>`
  )
  .join("\n")}
  </dependencies>
</project>
`;
}

/** A repository with an engine (a published Maven API and npm API) and a dialect building against them. */
function repository({ dialectPin = "1.0.0", dialectScope, lockLinksApi = true } = {}) {
  const root = mkdtempSync(join(tmpdir(), "plugin-apis-"));
  roots.push(root);
  const files = {
    "pom.xml": "<project><properties><shared.version>1.0.0</shared.version></properties></project>",
    "plugins/engine/plugin.json": "{}",
    "plugins/engine/backend/pom.xml": pom({ artifactId: "engine-plugin", version: "1.0.0" }),
    "plugins/engine/foundation/pom.xml": pom({ artifactId: "engine-foundation", version: "1.0.0", publish: true }),
    "plugins/engine/api/package.json": JSON.stringify({ name: "@example/engine-api", version: "1.0.0", publishConfig: { access: "public" } }),
    "plugins/engine/other/package.json": JSON.stringify({ name: "not-marked", version: "1.0.0" }),
    "plugins/engine/frontend/package.json": JSON.stringify({ name: "engine-frontend", private: true, version: "1.0.0", devDependencies: { "@example/engine-api": "1.0.0" } }),
    "plugins/dialect/plugin.json": "{}",
    "plugins/dialect/backend/pom.xml": pom({
      artifactId: "dialect-plugin",
      version: "0.1.0",
      properties: { "engine.version": dialectPin },
      dependencies: [{ artifactId: "engine-foundation", version: "${engine.version}", scope: dialectScope }]
    }),
    "plugins/dialect/frontend/package.json": JSON.stringify({ name: "dialect-frontend", private: true, version: "0.1.0", devDependencies: { "@example/engine-api": "^1.0.0" } }),
    "package-lock.json": JSON.stringify({
      packages: lockLinksApi
        ? { "node_modules/@example/engine-api": { resolved: "plugins/engine/api", link: true } }
        : { "plugins/dialect/frontend/node_modules/@example/engine-api": { version: "1.0.0" } }
    })
  };
  for (const [file, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), content);
  }
  git(root, "init", "-q", "-b", "master");
  git(root, "config", "user.email", "test@example.com");
  git(root, "config", "user.name", "Test");
  git(root, "config", "commit.gpgsign", "false");
  git(root, "config", "tag.gpgsign", "false");
  commit(root, "feat: start");
  return root;
}

function git(root, ...args) {
  return execFileSync("git", args, { cwd: root, encoding: "utf8" });
}

function commit(root, message) {
  git(root, "add", "-A");
  git(root, "commit", "-q", "--allow-empty", "-m", message);
}

function change(root, file, message) {
  writeFileSync(join(root, file), `${Date.now()}${Math.random()}`);
  commit(root, message);
}

describe("readPom", () => {
  test("reads the module's own coordinates after the parent, its properties and dependencies", () => {
    const model = readPom(pom({ artifactId: "a", version: "1.2.3", publish: true, dependencies: [{ artifactId: "b", version: "${x}", scope: "test" }] }));
    assert.equal(model.groupId, "com.example");
    assert.equal(model.artifactId, "a");
    assert.equal(model.version, "1.2.3");
    assert.equal(model.properties["queryeer.publish"], "true");
    assert.deepEqual(model.dependencies, [{ groupId: "com.example", artifactId: "b", version: "${x}", scope: "test" }]);
  });
});

describe("findApis", () => {
  test("finds the Maven modules marked queryeer.publish and the packages with a publishConfig that aren't private", () => {
    const root = repository();
    assert.deepEqual(
      findApis(root, "plugins/engine").map((api) => [api.kind, api.dir, api.artifactId ?? api.name, api.version]),
      [
        ["npm", "plugins/engine/api", "@example/engine-api", "1.0.0"],
        ["maven", "plugins/engine/foundation", "engine-foundation", "1.0.0"]
      ]
    );
    assert.deepEqual(findApis(root, "plugins/dialect"), []);
  });
});

describe("changedApis", () => {
  test("publishes every API on a first release, then only those changed by more than a release commit", () => {
    const root = repository();
    assert.equal(changedApis(root, "plugins/engine", "HEAD").apis.length, 2);
    git(root, "tag", "engine/v1.0.0");

    change(root, "plugins/engine/backend/x.txt", "fix: backend only");
    change(root, "plugins/engine/api/x.txt", "release(engine): v1.1.0");
    git(root, "tag", "engine/v1.1.0");
    const release = changedApis(root, "plugins/engine", "engine/v1.1.0");
    assert.equal(release.previousTag, "engine/v1.0.0");
    assert.deepEqual(release.apis, []);

    change(root, "plugins/engine/foundation/x.txt", "feat: a new API");
    git(root, "tag", "engine/v1.2.0");
    assert.deepEqual(changedApis(root, "plugins/engine", "engine/v1.2.0").apis.map((api) => api.dir), ["plugins/engine/foundation"]);
  });

  test("skips prerelease tags and the tag being released when finding the previous release", () => {
    const root = repository();
    git(root, "tag", "engine/v1.0.0");
    change(root, "plugins/engine/backend/x.txt", "feat: more");
    git(root, "tag", "engine/v1.1.0-beta.1");
    git(root, "tag", "engine/v1.1.0");
    assert.equal(previousReleaseTag(root, "engine", "engine/v1.1.0"), "engine/v1.0.0");
    assert.equal(previousReleaseTag(root, "engine", "HEAD"), "engine/v1.1.0");
  });

  test("with the released tags given, a tag without a GitHub Release (its publish failed) published nothing", () => {
    const root = repository();
    git(root, "tag", "engine/v1.0.0");
    change(root, "plugins/engine/foundation/x.txt", "feat: a new API");
    git(root, "tag", "engine/v1.1.0");
    change(root, "plugins/engine/backend/x.txt", "fix: the publish");
    git(root, "tag", "engine/v1.1.1");
    const released = new Set(["engine/v1.0.0"]);
    assert.deepEqual(changedApis(root, "plugins/engine", "engine/v1.1.1", new Set()).apis.length, 2);
    const retry = changedApis(root, "plugins/engine", "engine/v1.1.1", released);
    assert.equal(retry.previousTag, "engine/v1.0.0");
    assert.deepEqual(retry.apis.map((api) => api.dir), ["plugins/engine/foundation"]);
  });
});

describe("unreleasedPins", () => {
  test("refuses building against another plugin's API that isn't released yet", () => {
    const problems = unreleasedPins(repository(), "plugins/dialect");
    assert.equal(problems.length, 2);
    assert.match(problems[0], /engine-foundation 1\.0\.0 .* isn't released \(no tag engine\/v1\.0\.0\)/);
    assert.match(problems[1], /@example\/engine-api 1\.0\.0 .* isn't released/);
  });

  test("accepts it once released, and refuses again when the API changes after the release", () => {
    const root = repository();
    git(root, "tag", "engine/v1.0.0");
    assert.deepEqual(unreleasedPins(root, "plugins/dialect"), []);
    change(root, "plugins/engine/foundation/x.txt", "feat: unreleased API");
    assert.match(unreleasedPins(root, "plugins/dialect").join("\n"), /engine-foundation 1\.0\.0 .* has changed since engine\/v1\.0\.0/);
  });

  test("ignores a published version (another version than the module's, or the npm registry's copy) and test dependencies", () => {
    assert.deepEqual(unreleasedPins(repository({ dialectPin: "0.9.0", lockLinksApi: false }), "plugins/dialect"), []);
    assert.deepEqual(unreleasedPins(repository({ dialectScope: "test", lockLinksApi: false }), "plugins/dialect"), []);
  });

  test("refuses a version that was released without publishing the API, or without a GitHub Release", () => {
    const root = repository();
    git(root, "tag", "engine/v0.9.0");
    change(root, "plugins/engine/backend/x.txt", "fix: backend only");
    git(root, "tag", "engine/v1.0.0");
    assert.match(unreleasedPins(root, "plugins/dialect", undefined).join("\n"), /engine-foundation 1\.0\.0, which engine\/v1\.0\.0 didn't publish/);

    const fresh = repository();
    git(fresh, "tag", "engine/v1.0.0");
    assert.match(unreleasedPins(fresh, "plugins/dialect", new Set()).join("\n"), /engine\/v1\.0\.0 has no GitHub Release/);
    assert.deepEqual(unreleasedPins(fresh, "plugins/dialect", new Set(["engine/v1.0.0"])), []);
  });

  test("doesn't check a plugin's own APIs", () => {
    assert.deepEqual(unreleasedPins(repository(), "plugins/engine"), []);
  });
});
