// node --test shared/scripts/plugin-apis.test.mjs
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, describe, test } from "node:test";
import { changedApis, findApis, previousReleaseTag, readPom, satisfiesRange, unreleasedPins } from "./plugin-apis.mjs";
import { parseTargets, releasePlan, releaseRef } from "./release-plan.mjs";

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
function repository({ dialectPin = "1.0.0", dialectScope, lockLinksApi = true, dialectRange = "^1.0.0" } = {}) {
  const root = mkdtempSync(join(tmpdir(), "plugin-apis-"));
  roots.push(root);
  const files = {
    "pom.xml": "<project><properties><shared.version>1.0.0</shared.version></properties></project>",
    "plugins/engine/plugin.json": JSON.stringify({ id: "x.engine", name: "Engine", version: "1.0.0" }),
    "plugins/engine/backend/pom.xml": pom({ artifactId: "engine-plugin", version: "1.0.0" }),
    "plugins/engine/foundation/pom.xml": pom({ artifactId: "engine-foundation", version: "1.0.0", publish: true }),
    "plugins/engine/api/package.json": JSON.stringify({ name: "@example/engine-api", version: "1.0.0", publishConfig: { access: "public" } }),
    "plugins/engine/other/package.json": JSON.stringify({ name: "not-marked", version: "1.0.0" }),
    "plugins/engine/frontend/package.json": JSON.stringify({ name: "engine-frontend", private: true, version: "1.0.0", devDependencies: { "@example/engine-api": "1.0.0" } }),
    "plugins/dialect/plugin.json": JSON.stringify({ id: "x.dialect", name: "Dialect", version: "0.1.0" }),
    "plugins/dialect/backend/pom.xml": pom({
      artifactId: "dialect-plugin",
      version: "0.1.0",
      properties: { "engine.version": dialectPin },
      dependencies: [{ artifactId: "engine-foundation", version: "${engine.version}", scope: dialectScope }]
    }),
    "plugins/dialect/frontend/package.json": JSON.stringify({ name: "dialect-frontend", private: true, version: "0.1.0", devDependencies: { "@example/engine-api": dialectRange } }),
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

  test("accepts an npm API released without a change when the range accepts the version published before, with the same code", () => {
    const release = (root, version) => {
      writeFileSync(join(root, "plugins/engine/api/package.json"), JSON.stringify({ name: "@example/engine-api", version, publishConfig: { access: "public" } }));
      writeFileSync(join(root, "plugins/engine/foundation/pom.xml"), pom({ artifactId: "engine-foundation", version, publish: true }));
      commit(root, `release(engine): v${version}`);
      git(root, "tag", `engine/v${version}`);
    };
    const root = repository();
    git(root, "tag", "engine/v1.0.0");
    change(root, "plugins/engine/backend/x.txt", "fix: backend only");
    release(root, "1.0.1");
    assert.deepEqual(unreleasedPins(root, "plugins/dialect"), []);
    assert.deepEqual(unreleasedPins(root, "plugins/dialect", new Set(["engine/v1.0.0", "engine/v1.0.1"])), []);
    // 1.0.0 without a GitHub Release published nothing, so 1.0.1 publishes the API itself
    assert.deepEqual(unreleasedPins(root, "plugins/dialect", new Set(["engine/v1.0.1"])), []);

    const exact = repository({ dialectRange: "1.0.1" });
    git(exact, "tag", "engine/v1.0.0");
    change(exact, "plugins/engine/backend/x.txt", "fix: backend only");
    release(exact, "1.0.1");
    assert.match(unreleasedPins(exact, "plugins/dialect").join("\n"), /@example\/engine-api 1\.0\.1, which engine\/v1\.0\.1 didn't publish/);
  });

  test("satisfiesRange: exact, ^ and ~ ranges", () => {
    assert.ok(satisfiesRange("0.28.0", "^0.28.0"));
    assert.ok(satisfiesRange("0.28.5", "^0.28.1") === true && !satisfiesRange("0.28.0", "^0.28.1"));
    assert.ok(!satisfiesRange("0.29.0", "^0.28.0"));
    assert.ok(satisfiesRange("1.4.0", "^1.2.3") && !satisfiesRange("2.0.0", "^1.2.3"));
    assert.ok(satisfiesRange("0.0.3", "^0.0.3") && !satisfiesRange("0.0.4", "^0.0.3"));
    assert.ok(satisfiesRange("1.2.9", "~1.2.3") && !satisfiesRange("1.3.0", "~1.2.3"));
    assert.ok(satisfiesRange("1.2.3", "1.2.3") && !satisfiesRange("1.2.4", "1.2.3"));
    assert.ok(!satisfiesRange("1.2.3", ">=1.0.0") && !satisfiesRange("1.2.3", "workspace:*"));
  });

  test("doesn't check a plugin's own APIs", () => {
    assert.deepEqual(unreleasedPins(repository(), "plugins/engine"), []);
  });
});

describe("release-plan", () => {
  test("names release tags or plugin folders, each plugin once", () => {
    assert.deepEqual(parseTargets(["engine/v1.0.0 dialect/v0.1.0"]).targets.map((target) => target.plugin), ["engine", "dialect"]);
    assert.equal(parseTargets(["engine", "dialect"]).kind, "folders");
    assert.throws(() => parseTargets(["engine/v1.0.0", "dialect"]), /not both/);
    assert.throws(() => parseTargets(["engine/v1.0.0", "engine/v1.1.0"]), /engine is named twice/);
    assert.throws(() => parseTargets(["../x"]), /Not a release tag or a plugin folder/);
    assert.throws(() => parseTargets(["engine/v1.0.0,dialect/v0.1.0"]), /Not a release tag or a plugin folder/);
  });

  test("builds the newest tag, which must have the others in its history", () => {
    const root = repository();
    git(root, "tag", "engine/v1.0.0");
    change(root, "plugins/dialect/backend/x.txt", "release(dialect): v0.1.0");
    git(root, "tag", "dialect/v0.1.0");
    assert.equal(releaseRef(root, parseTargets(["dialect/v0.1.0", "engine/v1.0.0"])), "dialect/v0.1.0");
    assert.throws(() => releaseRef(root, parseTargets(["engine/v9.0.0"])), /doesn't exist/);

    change(root, "plugins/engine/foundation/z.txt", "feat: after engine's release");
    change(root, "plugins/dialect/backend/z.txt", "release(dialect): v0.2.0");
    git(root, "tag", "dialect/v0.2.0");
    assert.throws(() => releaseRef(root, parseTargets(["engine/v1.0.0", "dialect/v0.2.0"])), /engine\/v1\.0\.0 can't be released with dialect\/v0\.2\.0: other commits came between them/);

    git(root, "checkout", "-q", "-b", "side", "engine/v1.0.0");
    change(root, "plugins/engine/backend/y.txt", "fix: elsewhere");
    git(root, "tag", "other/v1.0.0");
    assert.throws(() => releaseRef(root, parseTargets(["dialect/v0.1.0", "other/v1.0.0"])), /aren't on one line/);
  });

  test("plans one round: the APIs of every plugin, and a dependent on an API tagged in the same round", () => {
    const root = repository();
    git(root, "tag", "engine/v1.0.0");
    change(root, "plugins/dialect/backend/x.txt", "release(dialect): v0.1.0");
    git(root, "tag", "dialect/v0.1.0");

    const plan = releasePlan(root, parseTargets(["engine/v1.0.0", "dialect/v0.1.0"]), { releasedTags: new Set() });
    assert.deepEqual(plan.tags, ["engine/v1.0.0", "dialect/v0.1.0"]);
    assert.deepEqual(plan.mavenModules, ["plugins/engine/foundation"]);
    assert.deepEqual(plan.mavenCoordinates, ["com.example:engine-foundation:1.0.0"]);
    assert.deepEqual(plan.npmPackages, ["@example/engine-api@1.0.0"]);
  });

  test("the pin check counts the round's tags and the released ones, not a tag whose round failed", () => {
    const root = repository();
    git(root, "tag", "engine/v1.0.0");
    change(root, "plugins/dialect/backend/x.txt", "release(dialect): v0.1.0");
    git(root, "tag", "dialect/v0.1.0");
    assert.throws(() => releasePlan(root, parseTargets(["dialect/v0.1.0"]), { releasedTags: new Set() }), /engine\/v1\.0\.0 has no GitHub Release/);
    assert.equal(releasePlan(root, parseTargets(["dialect/v0.1.0"]), { releasedTags: new Set(["engine/v1.0.0"]) }).tags[0], "dialect/v0.1.0");
    assert.equal(releasePlan(root, parseTargets(["engine/v1.0.0", "dialect/v0.1.0"]), { releasedTags: new Set() }).tags.length, 2);
  });

  test("a dry run of plugin folders counts the others named as released in the same round", () => {
    const root = repository();
    assert.throws(() => releasePlan(root, parseTargets(["dialect"]), { releasedTags: new Set() }), /isn't released/);
    assert.deepEqual(releasePlan(root, parseTargets(["engine", "dialect"]), { releasedTags: new Set() }).tags, ["engine/v1.0.0", "dialect/v0.1.0"]);
  });

  test("release notes: the version's section, or the commits since for a dry run of a folder whose version is released", () => {
    const root = repository();
    const notes = (targets) => releasePlan(root, parseTargets(targets), { releasedTags: new Set() }).plugins.map((plugin) => plugin.notes);
    assert.deepEqual(notes(["engine"]), ["1.0.0"]);
    git(root, "tag", "engine/v1.0.0");
    assert.deepEqual(notes(["engine"]), ["unreleased"]);
    assert.deepEqual(notes(["engine/v1.0.0"]), ["1.0.0"]);
  });

  test("refuses a tag already released and a version that isn't the one committed", () => {
    const root = repository();
    git(root, "tag", "engine/v1.0.0");
    git(root, "tag", "engine/v1.1.0");
    assert.throws(() => releasePlan(root, parseTargets(["engine/v1.0.0"]), { releasedTags: new Set(["engine/v1.0.0"]) }), /already has a GitHub Release/);
    assert.equal(releasePlan(root, parseTargets(["engine/v1.0.0"]), { releasedTags: new Set(["engine/v1.0.0"]), allowReleased: true }).tags[0], "engine/v1.0.0");
    assert.throws(() => releasePlan(root, parseTargets(["engine/v1.1.0"]), { releasedTags: new Set() }), /at 1\.0\.0 in the release commit, not engine\/v1\.1\.0's 1\.1\.0/);
  });
});
