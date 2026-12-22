// A plugin's published APIs: the Maven modules and npm packages under plugins/<name>/ that a release of the plugin
// publishes to Maven Central and npm (the engines' foundations, the SQL parser library, @queryeer/jdbc-api, ...).
//   Maven: a module whose pom.xml sets the property <queryeer.publish>true</queryeer.publish>
//   npm:   a package.json in the plugin's folders that isn't "private" and has a "publishConfig"
// An API carries its plugin's version (plugin-version.mjs sets both) and is published only when it changed since the
// plugin's previous release, so its published versions have gaps. Dependents pin a published version.
//
// The previous release is the latest x.y.z tag before; with RELEASED_TAGS set (newline-separated, the workflows pass
// the tags that have a GitHub Release), only one of those: a tag whose publish failed, and so got no GitHub Release,
// published nothing, and its changes are still to publish.
//
//   node shared/scripts/plugin-apis.mjs plugins/<name>
//       lists them
//   node shared/scripts/plugin-apis.mjs plugins/<name> --changed <ref>
//       only those with commits (other than release commits) since the plugin's previous release tag before <ref>, the
//       tag being released or HEAD; all of them on a first release (release-plan.mjs plans a release with it)
//   node shared/scripts/plugin-apis.mjs plugins/<name> --check-pins
//       fails when the plugin builds against another plugin's API as it is in this repository (same version, so the
//       Maven reactor or the npm workspace supplies it) while that API has changes its published version lacks
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const RELEASE_COMMIT = /^release(\(.+?\))?:/;
const PLAIN_VERSION = /^\d+\.\d+\.\d+$/;

/** The published APIs of the plugin in `pluginPath` (relative to the repository, e.g. plugins/jdbc). */
export function findApis(repoRoot, pluginPath) {
  const pluginDir = resolve(repoRoot, pluginPath);
  const plugin = pluginPath.replace(/\\/g, "/").split("/").pop();
  const apis = [];
  for (const entry of readdirSync(pluginDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    if (!entry.isDirectory()) {
      continue;
    }
    const dir = relative(repoRoot, join(pluginDir, entry.name)).replace(/\\/g, "/");
    const pom = join(repoRoot, dir, "pom.xml");
    if (existsSync(pom)) {
      const model = readPom(readFileSync(pom, "utf8"));
      if (model.properties["queryeer.publish"] === "true") {
        apis.push({ kind: "maven", plugin, dir, groupId: model.groupId, artifactId: model.artifactId, version: model.version });
      }
    }
    const packageJson = join(repoRoot, dir, "package.json");
    if (existsSync(packageJson)) {
      const json = JSON.parse(readFileSync(packageJson, "utf8"));
      if (json.private !== true && json.publishConfig) {
        apis.push({ kind: "npm", plugin, dir, name: json.name, version: json.version });
      }
    }
  }
  return apis;
}

/** Every plugin's published APIs. */
export function findAllApis(repoRoot) {
  return readdirSync(join(repoRoot, "plugins"), { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && existsSync(join(repoRoot, "plugins", entry.name, "plugin.json")))
    .flatMap((entry) => findApis(repoRoot, `plugins/${entry.name}`));
}

/** The tags with a GitHub Release, from RELEASED_TAGS; undefined (every tag counts) when it isn't set. Pass null to the functions below to count every tag whatever the environment says. */
export function releasedTagsFromEnv(env = process.env) {
  return env.RELEASED_TAGS === undefined ? undefined : new Set(env.RELEASED_TAGS.split(/\s+/).filter(Boolean));
}

/**
 * The plugin's latest x.y.z release tag in the history of `ref`, other than `ref` itself; undefined on a first release.
 * With `releasedTags`, only one of those.
 */
export function previousReleaseTag(repoRoot, plugin, ref, releasedTags = releasedTagsFromEnv()) {
  const tags = git(repoRoot, ["tag", "--merged", ref, "--list", `${plugin}/v*`, "--sort=-version:refname"]).split("\n");
  return tags.find((tag) => tag && tag !== ref && PLAIN_VERSION.test(tag.slice(plugin.length + 2)) && (!releasedTags || releasedTags.has(tag)));
}

/** Whether `dir` has commits other than release commits in `since..ref`; always true without `since`. */
export function changedSince(repoRoot, dir, since, ref) {
  if (!since) {
    return true;
  }
  const subjects = git(repoRoot, ["log", "--format=%s", `${since}..${ref}`, "--", dir]).split("\n").filter(Boolean);
  return subjects.some((subject) => !RELEASE_COMMIT.test(subject));
}

/** The APIs of the plugin that changed since its previous release before `ref`, and that tag. */
export function changedApis(repoRoot, pluginPath, ref, releasedTags = releasedTagsFromEnv()) {
  const plugin = pluginPath.replace(/\\/g, "/").split("/").pop();
  const apis = findApis(repoRoot, pluginPath);
  const previousTag = previousReleaseTag(repoRoot, plugin, ref, releasedTags);
  if (apis.length === 0) {
    return { previousTag, apis };
  }
  return { previousTag, apis: apis.filter((api) => changedSince(repoRoot, api.dir, previousTag, ref)) };
}

/**
 * Where the plugin builds against another plugin's API as it is in this repository while that API has changes since
 * the release of that version, or that version was never published (not released, or released without a change to
 * the API, or without a GitHub Release when `releasedTags` is given). Maven: a dependency pinned at the API module's
 * own version (the reactor builds it with -am). npm: a dependency the lockfile links to the workspace.
 */
export function unreleasedPins(repoRoot, pluginPath, releasedTags = releasedTagsFromEnv(), sameRound = new Set()) {
  const plugin = pluginPath.replace(/\\/g, "/").split("/").pop();
  const others = findAllApis(repoRoot).filter((api) => api.plugin !== plugin);
  const rootProperties = readPom(readFileSync(join(repoRoot, "pom.xml"), "utf8")).properties;
  const lock = existsSync(join(repoRoot, "package-lock.json")) ? JSON.parse(readFileSync(join(repoRoot, "package-lock.json"), "utf8")) : { packages: {} };
  const problems = [];
  const inRepo = [];

  for (const entry of readdirSync(resolve(repoRoot, pluginPath), { withFileTypes: true })) {
    if (!entry.isDirectory()) {
      continue;
    }
    const dir = `${pluginPath.replace(/\\/g, "/")}/${entry.name}`;
    const pom = join(repoRoot, dir, "pom.xml");
    if (existsSync(pom)) {
      const model = readPom(readFileSync(pom, "utf8"));
      const properties = { ...rootProperties, ...model.properties, "project.version": model.version };
      for (const dependency of model.dependencies) {
        const api = others.find((candidate) => candidate.kind === "maven" && candidate.groupId === dependency.groupId && candidate.artifactId === dependency.artifactId);
        const version = dependency.version?.replace(/\$\{([^}]+)\}/g, (match, name) => properties[name] ?? match);
        // A test dependency isn't in what's released
        if (api && version === api.version && dependency.scope !== "test") {
          inRepo.push({ from: dir, api, label: `${api.groupId}:${api.artifactId}` });
        }
      }
    }
    const packageJson = join(repoRoot, dir, "package.json");
    if (existsSync(packageJson)) {
      const json = JSON.parse(readFileSync(packageJson, "utf8"));
      const declared = [json.dependencies, json.devDependencies, json.peerDependencies].filter(Boolean);
      const names = new Set(declared.flatMap((section) => Object.keys(section)));
      for (const api of others.filter((candidate) => candidate.kind === "npm" && names.has(candidate.name))) {
        const ranges = declared.map((section) => section[api.name]).filter((range) => range !== undefined);
        // Nested under the package: its own copy from the registry. Otherwise the hoisted entry, a link to the workspace
        const nested = lock.packages?.[`${dir}/node_modules/${api.name}`];
        const hoisted = lock.packages?.[`node_modules/${api.name}`];
        if (!nested && hoisted?.link) {
          inRepo.push({ from: dir, api, label: api.name, ranges });
        }
      }
    }
  }

  for (const { from, api, label, ranges } of inRepo) {
    // A dry run of a round: that plugin is released with this one, at its current version
    if (sameRound.has(api.plugin)) {
      continue;
    }
    const tag = `${api.plugin}/v${api.version}`;
    const exists = git(repoRoot, ["tag", "--list", tag]).trim() === tag;
    const advice = `Release ${api.plugin} first, or depend on a published version.`;
    if (!exists || (releasedTags && !releasedTags.has(tag))) {
      problems.push(`${from} builds against ${label} ${api.version} from this repository, which isn't released (${exists ? `${tag} has no GitHub Release` : `no tag ${tag}`}). ${advice}`);
    } else if (changedSince(repoRoot, api.dir, tag, "HEAD")) {
      problems.push(`${from} builds against ${label} ${api.version} from this repository, which has changed since ${tag}. ${advice}`);
    } else if (!changedApis(repoRoot, `plugins/${api.plugin}`, tag, releasedTags).apis.some((candidate) => candidate.dir === api.dir)) {
      // An npm range that accepts the version an earlier release published, with the same code (unchanged since then)
      const published = ranges && lastPublished(repoRoot, api, tag, releasedTags);
      if (published && ranges.every((range) => satisfiesRange(published.version, range))) {
        continue;
      }
      problems.push(`${from} builds against ${label} ${api.version}, which ${tag} didn't publish (the API hadn't changed since the release before). ${advice}`);
    }
  }
  return problems;
}

/**
 * The latest release up to `tag` that published the API, when the API hasn't changed since (so that release's version
 * has the same code as this repository's).
 */
function lastPublished(repoRoot, api, tag, releasedTags) {
  const prefix = `${api.plugin}/v`;
  const tags = git(repoRoot, ["tag", "--merged", tag, "--list", `${prefix}*`, "--sort=-version:refname"])
    .split("\n")
    .filter((candidate) => candidate && PLAIN_VERSION.test(candidate.slice(prefix.length)) && (!releasedTags || releasedTags.has(candidate)));
  for (const candidate of tags) {
    if (changedApis(repoRoot, `plugins/${api.plugin}`, candidate, releasedTags).apis.some((published) => published.dir === api.dir)) {
      return changedSince(repoRoot, api.dir, candidate, "HEAD") ? undefined : { tag: candidate, version: candidate.slice(prefix.length) };
    }
  }
  return undefined;
}

/** Whether a plain x.y.z version is in an npm range: an exact version, ^x.y.z or ~x.y.z; anything else counts as no. */
export function satisfiesRange(version, range) {
  const parse = (text) => text.split(".").map(Number);
  const match = /^([\^~]?)(\d+\.\d+\.\d+)$/.exec(range.trim());
  if (!match || !PLAIN_VERSION.test(version)) {
    return false;
  }
  const [operator, base] = [match[1], parse(match[2])];
  const actual = parse(version);
  const compare = (a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
  if (operator === "") {
    return compare(actual, base) === 0;
  }
  if (compare(actual, base) < 0) {
    return false;
  }
  if (operator === "~") {
    return actual[0] === base[0] && actual[1] === base[1];
  }
  // ^: the leftmost non-zero part stays
  if (base[0] > 0) {
    return actual[0] === base[0];
  }
  if (base[1] > 0) {
    return actual[0] === 0 && actual[1] === base[1];
  }
  return compare(actual, base) === 0;
}

/** The parts of a pom.xml read here; the module's own coordinates come after </parent>, falling back to the parent's groupId. */
export function readPom(text) {
  const xml = text.replace(/<!--[\s\S]*?-->/g, "");
  const parentEnd = xml.indexOf("</parent>");
  const parent = parentEnd >= 0 ? xml.slice(0, parentEnd) : "";
  const own = parentEnd >= 0 ? xml.slice(parentEnd) : xml;
  const head = own.split(/<(?:dependencies|dependencyManagement|build|profiles|properties)>/)[0];
  const tag = (source, name) => new RegExp(`<${name}>\\s*([^<]*?)\\s*</${name}>`).exec(source)?.[1];
  const properties = {};
  const propertiesBlock = /<properties>([\s\S]*?)<\/properties>/.exec(own)?.[1] ?? "";
  for (const match of propertiesBlock.matchAll(/<([\w.-]+)>\s*([^<]*?)\s*<\/\1>/g)) {
    properties[match[1]] = match[2];
  }
  const dependenciesBlock = /<dependencies>([\s\S]*?)<\/dependencies>/.exec(own.replace(/<dependencyManagement>[\s\S]*?<\/dependencyManagement>/, ""))?.[1] ?? "";
  const dependencies = [...dependenciesBlock.matchAll(/<dependency>([\s\S]*?)<\/dependency>/g)].map((match) => {
    const body = match[1].replace(/<exclusions>[\s\S]*?<\/exclusions>/, "");
    return { groupId: tag(body, "groupId"), artifactId: tag(body, "artifactId"), version: tag(body, "version"), scope: tag(body, "scope") };
  });
  return {
    groupId: tag(head, "groupId") ?? tag(parent, "groupId"),
    artifactId: tag(head, "artifactId"),
    version: tag(head, "version") ?? tag(parent, "version"),
    properties,
    dependencies
  };
}

function git(repoRoot, args) {
  return execFileSync("git", args, { cwd: repoRoot, encoding: "utf8" });
}

function main() {
  const repoRoot = resolve(fileURLToPath(import.meta.url), "..", "..", "..");
  const [pluginArg, option, value] = process.argv.slice(2);
  if (!pluginArg || (option && !["--changed", "--check-pins"].includes(option)) || (option === "--changed" && !value)) {
    fail("Usage: plugin-apis.mjs plugins/<name> [--changed <ref> | --check-pins]");
  }
  const pluginPath = relative(repoRoot, resolve(repoRoot, pluginArg)).replace(/\\/g, "/");
  if (!existsSync(join(repoRoot, pluginPath, "plugin.json"))) {
    fail(`${pluginPath} is not a plugin (no plugin.json)`);
  }

  if (option === "--check-pins") {
    const problems = unreleasedPins(repoRoot, pluginPath);
    if (problems.length > 0) {
      fail(problems.join("\n"));
    }
    console.log(`${pluginPath} builds only against released APIs of other plugins.`);
    return;
  }

  let apis = findApis(repoRoot, pluginPath);
  if (option === "--changed") {
    const changed = changedApis(repoRoot, pluginPath, value);
    const all = apis;
    apis = changed.apis;
    console.log(`Previous release: ${changed.previousTag ?? "none (first release: every API is published)"}`);
    for (const api of all) {
      const published = apis.some((candidate) => candidate.dir === api.dir && candidate.kind === api.kind);
      console.log(`  ${describe(api)}: ${published ? "changed, published with this release" : "unchanged, not published"}`);
    }
    return;
  }
  console.log(apis.length === 0 ? `${pluginPath} publishes no APIs.` : apis.map((api) => `${describe(api)} ${api.version} (${api.dir})`).join("\n"));
}

function describe(api) {
  return api.kind === "maven" ? `Maven ${api.groupId}:${api.artifactId}` : `npm ${api.name}`;
}

function fail(message) {
  console.error(`plugin-apis: ${message}`);
  process.exit(1);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
