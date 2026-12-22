// Plans a release of one or more plugins for release-plugin.yml and recover-maven-release.yml: which commit to build,
// each plugin's version, and the APIs to publish (plugin-apis.mjs), all of them in one Maven Central deployment and
// one npm job.
//
//   node shared/scripts/release-plan.mjs ref <targets...>
//       prints the commit to check out: the newest of the tags (the others must be in its history), or HEAD for
//       plugin folders
//   node shared/scripts/release-plan.mjs plan <targets...> [--allow-released]
//       run at that commit: checks the targets and prints the plan; with GITHUB_OUTPUT set, writes the outputs
//       matrix (JSON: plugin, version, tag, id, name, prerelease), tags, maven_modules (for mvn -pl),
//       maven_coordinates (groupId:artifactId:version) and npm_packages (name@version)
//
// Targets are release tags (<plugin>/v<version>: a release, or a dry run of it) or plugin folder names (a dry run of
// the current versions), not both. RELEASED_TAGS (newline- or space-separated, the tags with a GitHub Release) decides
// the previous release of each plugin (plugin-apis.mjs) and refuses a tag already released, unless --allow-released
// (recovery verifies a release that may have finished).
import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { changedApis, releasedTagsFromEnv, unreleasedPins } from "./plugin-apis.mjs";

const TAG = /^([a-z0-9-]+)\/v(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/;
const FOLDER = /^[a-z0-9-]+$/;

/** Splits targets into tags or folders; throws on a mix or on anything else. */
export function parseTargets(targets) {
  // Spaces only: the run's name lists the targets, and the duplicate checks split it on spaces
  const list = targets.flatMap((target) => target.split(/\s+/)).filter(Boolean);
  if (list.length === 0) {
    throw new Error("Name at least one release tag (<plugin>/v<version>) or plugin folder.");
  }
  const tags = list.filter((target) => TAG.test(target));
  const folders = list.filter((target) => !TAG.test(target) && FOLDER.test(target));
  const other = list.filter((target) => !TAG.test(target) && !FOLDER.test(target));
  if (other.length > 0) {
    throw new Error(`Not a release tag or a plugin folder: ${other.join(" ")}`);
  }
  if (tags.length > 0 && folders.length > 0) {
    throw new Error("Name release tags or plugin folders, not both.");
  }
  const plugins = (tags.length > 0 ? tags.map((tag) => TAG.exec(tag)[1]) : folders);
  const duplicate = plugins.find((plugin, index) => plugins.indexOf(plugin) !== index);
  if (duplicate) {
    throw new Error(`${duplicate} is named twice.`);
  }
  return tags.length > 0
    ? { kind: "tags", targets: tags.map((tag) => ({ plugin: TAG.exec(tag)[1], version: TAG.exec(tag)[2], tag })) }
    : { kind: "folders", targets: folders.map((plugin) => ({ plugin })) };
}

/** The commit to build: the newest tag, which has every other one in its history; HEAD for folders. */
export function releaseRef(repoRoot, parsed) {
  if (parsed.kind === "folders") {
    return "HEAD";
  }
  for (const { tag } of parsed.targets) {
    if (git(repoRoot, ["tag", "--list", tag]).trim() !== tag) {
      throw new Error(`Tag ${tag} doesn't exist.`);
    }
  }
  const newest = parsed.targets.find(({ tag }) => parsed.targets.every((other) => isAncestor(repoRoot, other.tag, tag)));
  if (!newest) {
    throw new Error(`The tags aren't on one line of history (each a release commit after the other): ${parsed.targets.map((target) => target.tag).join(" ")}`);
  }
  // Everything is built at the newest tag, so between each tag and it there may be release commits only: other
  // commits would be built into an older tag's ZIP and published under its version
  for (const { tag } of parsed.targets) {
    const later = git(repoRoot, ["log", "--format=%h %s", `${tag}..${newest.tag}`]).split("\n").filter(Boolean).filter((line) => !/^\S+ release(\(.+?\))?:/.test(line));
    if (later.length > 0) {
      throw new Error(`${tag} can't be released with ${newest.tag}: other commits came between them (${later.join("; ")}). Release it on its own, or as a new version.`);
    }
  }
  return newest.tag;
}

/** The release plan, at the checked-out release commit. Throws when a target can't be released. */
export function releasePlan(repoRoot, parsed, { releasedTags = releasedTagsFromEnv(), allowReleased = false } = {}) {
  const problems = [];
  const plugins = [];
  const apis = [];
  for (const target of parsed.targets) {
    const path = `plugins/${target.plugin}`;
    if (!existsSync(join(repoRoot, path, "plugin.json"))) {
      problems.push(`${target.plugin} is not a plugin in this repository (no ${path}/plugin.json).`);
      continue;
    }
    const manifest = JSON.parse(readFileSync(join(repoRoot, path, "plugin.json"), "utf8"));
    const version = target.version ?? manifest.version;
    const tag = target.tag ?? `${target.plugin}/v${version}`;
    if (manifest.version !== version) {
      problems.push(`${path}/plugin.json is at ${manifest.version} in the release commit, not ${tag}'s ${version}.`);
    }
    if (target.tag && !allowReleased && releasedTags?.has(target.tag)) {
      problems.push(`${target.tag} already has a GitHub Release. Release a new version instead of publishing it again (after a partly failed run, re-run its failed jobs).`);
    }
    // The tags with a GitHub Release and this round's own, which are published before their GitHub Releases. A dry
    // run of plugin folders counts the other plugins named as released in the same round
    const roundTags = parsed.targets.map((other) => other.tag).filter(Boolean);
    const pinReleased = releasedTags ? new Set([...releasedTags, ...roundTags]) : releasedTags;
    const sameRound = new Set(parsed.kind === "folders" ? parsed.targets.map((other) => other.plugin) : []);
    problems.push(...unreleasedPins(repoRoot, path, pinReleased, sameRound));
    const changed = changedApis(repoRoot, path, target.tag ?? "HEAD", releasedTags);
    for (const api of changed.apis) {
      apis.push({ ...api, version });
    }
    // The release notes: the version's section; for a dry run of a folder whose version is already tagged (released),
    // the commits since, which the next release would have
    const tagged = parsed.kind === "folders" && git(repoRoot, ["tag", "--list", tag]).trim() === tag;
    const notes = tagged ? "unreleased" : version;
    plugins.push({ plugin: target.plugin, version, tag, id: manifest.id, name: manifest.name, prerelease: version.includes("-"), notes, previousTag: changed.previousTag ?? null, apis: changed.apis.map(describe) });
  }
  if (problems.length > 0) {
    throw new Error(problems.join("\n"));
  }
  const maven = apis.filter((api) => api.kind === "maven");
  const npm = apis.filter((api) => api.kind === "npm");
  return {
    plugins,
    tags: plugins.map((plugin) => plugin.tag),
    mavenModules: maven.map((api) => api.dir),
    mavenCoordinates: maven.map((api) => `${api.groupId}:${api.artifactId}:${api.version}`),
    npmPackages: npm.map((api) => `${api.name}@${api.version}`)
  };
}

function describe(api) {
  return api.kind === "maven" ? `${api.groupId}:${api.artifactId}` : api.name;
}

function isAncestor(repoRoot, ancestor, ref) {
  try {
    execFileSync("git", ["merge-base", "--is-ancestor", ancestor, ref], { cwd: repoRoot, stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

function git(repoRoot, args) {
  return execFileSync("git", args, { cwd: repoRoot, encoding: "utf8" });
}

function main() {
  const repoRoot = resolve(fileURLToPath(import.meta.url), "..", "..", "..");
  const [command, ...rest] = process.argv.slice(2);
  const allowReleased = rest.includes("--allow-released");
  const targets = rest.filter((arg) => arg !== "--allow-released");
  if (!["ref", "plan"].includes(command)) {
    fail("Usage: release-plan.mjs ref <targets...> | plan <targets...> [--allow-released]");
  }
  try {
    const parsed = parseTargets(targets);
    if (command === "ref") {
      console.log(releaseRef(repoRoot, parsed));
      return;
    }
    const plan = releasePlan(repoRoot, parsed, { allowReleased });
    for (const plugin of plan.plugins) {
      console.log(`${plugin.name} ${plugin.version} (${plugin.tag}), previous release ${plugin.previousTag ?? "none"}: ${plugin.apis.length > 0 ? `publishes ${plugin.apis.join(", ")}` : "no APIs to publish"}`);
    }
    if (process.env.GITHUB_OUTPUT) {
      const matrix = plan.plugins.map(({ plugin, version, tag, id, name, prerelease, notes }) => ({ plugin, version, tag, id, name, prerelease, notes }));
      appendFileSync(
        process.env.GITHUB_OUTPUT,
        [
          `matrix=${JSON.stringify(matrix)}`,
          `tags=${plan.tags.join(" ")}`,
          `maven_modules=${plan.mavenModules.join(",")}`,
          `maven_coordinates=${plan.mavenCoordinates.join(" ")}`,
          `npm_packages=${plan.npmPackages.join(" ")}`
        ].join("\n") + "\n"
      );
    }
  } catch (error) {
    fail(error.message);
  }
}

function fail(message) {
  console.error(`release-plan: ${message}`);
  process.exit(1);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
