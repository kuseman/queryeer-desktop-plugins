// Generates a plugin's CHANGELOG.md from git history, like Queryeer Desktop's own generate-changelog.mjs.
//
//   node shared/scripts/generate-changelog.mjs plugins/<name> <output file> [--version <version>]
//
// With --version it writes only that version's section, without the title: the release notes for a GitHub Release.
// --version unreleased writes the commits since the latest tag (a dry run of a version that is already released).
//
// Only commits that touch plugins/<name> count, so other plugins' changes never show up. Each release tag
// <name>/v<semver> becomes a section, newest first; commits after the latest tag become a section for plugin.json's
// version (or "Unreleased" when that version is already tagged). Subjects are grouped by their conventional-commit
// type; a subject holding several ("feat: A fix: B") gives one entry per type. Needs the full history with tags
// (CI: fetch-depth 0); without git it writes a single placeholder section.

import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, relative, resolve } from "node:path";

const [pluginArg, outputArg, option, onlyVersion] = process.argv.slice(2);
if (!pluginArg || !outputArg || (option !== undefined && (option !== "--version" || !onlyVersion))) {
  console.error("Usage: node shared/scripts/generate-changelog.mjs plugins/<name> <output file> [--version <version>]");
  process.exit(2);
}

const repoRoot = resolve(import.meta.dirname, "..", "..");
const pluginDir = resolve(repoRoot, pluginArg);
const pluginPath = relative(repoRoot, pluginDir).replace(/\\/g, "/");
const tagPrefix = `${basename(pluginDir)}/v`;
const outputPath = resolve(outputArg);
const manifest = JSON.parse(readFileSync(resolve(pluginDir, "plugin.json"), "utf8"));

const TYPES = "feat|fix|chore|build|ci|docs|refactor|test|perf|style";
const CATEGORIES = ["Features", "Bug Fixes", "Chores", "Other Changes"];

function git(args) {
  try {
    return execFileSync("git", args, { cwd: repoRoot, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return undefined;
  }
}

function categorize(subject) {
  if (/^feat(\(.+?\))?!?:/i.test(subject)) {
    return "Features";
  }
  if (/^fix(\(.+?\))?!?:/i.test(subject)) {
    return "Bug Fixes";
  }
  if (new RegExp(`^(${TYPES})(\\(.+?\\))?!?:`, "i").test(subject)) {
    return "Chores";
  }
  return "Other Changes";
}

function formatSubject(subject) {
  const text = subject.replace(new RegExp(`^(${TYPES})(\\(.+?\\))?!?:\\s*`, "i"), "").trim();
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/**
 * Splits a subject holding several conventional commits ("feat: A fix(x): B") into one entry per type, like Queryeer Desktop's
 * generator. A new entry starts only at a space followed by a type, an optional scope and "!", a colon and a space.
 */
function splitConventionalCommits(subject) {
  const parts = subject
    .split(new RegExp(`\\s(?=(?:${TYPES})(?:\\([^)]*\\))?!?:\\s)`, "i"))
    .map((part) => part.trim())
    .filter((part) => part !== "");
  return parts.length > 1 ? parts : [subject.trim()];
}

/** Commit subjects in `range` that touch this plugin, grouped by category. */
function commits(range) {
  const groups = new Map(CATEGORIES.map((title) => [title, []]));
  const log = git(["log", range, "--no-merges", "--pretty=format:%s", "--", pluginPath]) ?? "";
  for (const subject of log.split(/\r?\n/).filter(Boolean)) {
    for (const entry of splitConventionalCommits(subject)) {
      if (/^release(\(.+?\))?:|^chore(\(.+?\))?: prepare for next development iteration/i.test(entry)) {
        continue;
      }
      groups.get(categorize(entry)).push(formatSubject(entry));
    }
  }
  return groups;
}

function isEmpty(groups) {
  return [...groups.values()].every((entries) => entries.length === 0);
}

function writeSection(lines, title, groups) {
  if (lines.at(-1) !== "") {
    lines.push("");
  }
  sections.push({ title, start: lines.length });
  lines.push(`## ${title}`, "");
  if (isEmpty(groups)) {
    lines.push("- Release build", "");
    return;
  }
  for (const [category, entries] of groups) {
    if (entries.length === 0) {
      continue;
    }
    lines.push(`### ${category}`, "");
    lines.push(...entries.map((entry) => `- ${entry}`), "");
  }
}

const lines = [`# ${manifest.name} Changelog`];
const sections = [];
const head = git(["rev-parse", "HEAD"]);
if (!head) {
  writeSection(lines, `v${manifest.version}`, new Map());
} else {
  const tags = (git(["tag", "-l", `${tagPrefix}*`, "--sort=-version:refname"]) ?? "").split(/\r?\n/).filter(Boolean);
  const latest = tags[0];
  const unreleased = commits(latest ? `${latest}..HEAD` : "HEAD");
  if (!latest || !isEmpty(unreleased)) {
    const tagged = tags.includes(`${tagPrefix}${manifest.version}`);
    writeSection(lines, tagged ? "Unreleased" : `v${manifest.version}`, unreleased);
  }
  tags.forEach((tag, index) => {
    const previous = tags[index + 1];
    writeSection(lines, `v${tag.slice(tagPrefix.length)}`, commits(previous ? `${previous}..${tag}` : tag));
  });
}

let output = lines;
if (onlyVersion) {
  const unreleased = onlyVersion === "unreleased";
  const index = sections.findIndex((section) => section.title === (unreleased ? "Unreleased" : `v${onlyVersion}`));
  if (index < 0 && unreleased) {
    output = ["## Unreleased", "", "- No changes since the latest release"];
  } else if (index < 0) {
    console.error(`generate-changelog: no section for v${onlyVersion}. Sections: ${sections.map((section) => section.title).join(", ") || "none"}`);
    process.exit(1);
  } else {
    output = lines.slice(sections[index].start, sections[index + 1]?.start);
  }
}

mkdirSync(dirname(outputPath), { recursive: true });
writeFileSync(outputPath, output.join("\n").trim() + "\n", "utf8");
console.log(`Generated ${relative(process.cwd(), outputPath)}`);
