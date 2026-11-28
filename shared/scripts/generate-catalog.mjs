// Builds the plugin catalog from this repository's GitHub Releases. See specs/plugin-catalog.md.
//
//   node shared/scripts/generate-catalog.mjs [--repo <owner/name>] [--previous <url | file>] [--out <file>]
//
//   --repo      defaults to GITHUB_REPOSITORY, then to kuseman/queryeer-desktop-plugins
//   --previous  the catalog published before; when its signature (<previous>.sig) verifies against
//               shared/catalog-keys.json, its entries are reused, so unchanged ZIPs are not downloaded again. A
//               missing, unreadable or unsigned one only means every ZIP is downloaded.
//   --out       defaults to dist/pages/catalog/list.json
//
// GITHUB_TOKEN, when set, authenticates the API calls (a public repository works without it). In GitHub Actions the
// job summary lists what changed since the previous signed catalog, for the maintainer to review before signing.
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { buildCatalog } from "./catalog.mjs";
import { formatCatalogChanges, readTrustedKeys, readVerifiedCatalog } from "./catalog-signature.mjs";

const repoRoot = resolve(fileURLToPath(import.meta.url), "..", "..", "..");
const options = parseArgs(process.argv.slice(2));
const repo = options.repo ?? process.env.GITHUB_REPOSITORY ?? "kuseman/queryeer-desktop-plugins";
if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) {
  fail(`--repo ${repo} is not <owner>/<name>`);
}
const outPath = resolve(repoRoot, options.out ?? "dist/pages/catalog/list.json");
const token = process.env.GITHUB_TOKEN;

try {
  const releases = await listReleases();
  const previous = options.previous ? await readPrevious(options.previous) : null;
  const { catalog, warnings, reused, downloaded } = await buildCatalog({
    repository: `https://github.com/${repo}`,
    releases,
    download,
    previous
  });
  for (const warning of warnings) {
    console.warn(process.env.GITHUB_ACTIONS ? `::warning::${warning}` : `warning: ${warning}`);
  }
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, `${JSON.stringify(catalog, null, 2)}\n`);

  console.log(`Wrote ${relative(repoRoot, outPath).replace(/\\/g, "/")}: ${downloaded} ZIPs downloaded, ${reused} reused`);
  const listing = catalog.plugins.map((plugin) => `${plugin.id}: ${plugin.versions.map((entry) => entry.version + (entry.prerelease ? " (prerelease)" : "")).join(", ")}`);
  for (const line of listing) {
    console.log(`  ${line}`);
  }
  const changes = formatCatalogChanges(previous, catalog);
  console.log(changes);
  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${changes}\n### Catalog\n\n${listing.map((line) => `- ${line}`).join("\n")}\n`);
  }
} catch (error) {
  fail(error.message);
}

async function listReleases() {
  const releases = [];
  for (let page = 1; ; page++) {
    const response = await request(`https://api.github.com/repos/${repo}/releases?per_page=100&page=${page}`, {
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      ...(token ? { Authorization: `Bearer ${token}` } : {})
    });
    const batch = await response.json();
    releases.push(...batch);
    if (batch.length < 100) {
      return releases;
    }
  }
}

async function download(url) {
  // Release asset URLs redirect to a storage host; the token stays with the API calls
  const response = await request(url, { Accept: "application/octet-stream" });
  return Buffer.from(await response.arrayBuffer());
}

/**
 * The published catalog, only when its signature verifies: its entries are signed again, so an entry nobody signed
 * must not be reused. Anything else only means every ZIP is downloaded.
 */
async function readPrevious(source) {
  try {
    const { catalog } = await readVerifiedCatalog(/^https?:\/\//.test(source) ? source : resolve(source), readTrustedKeys());
    return catalog;
  } catch (error) {
    console.warn(`warning: the published catalog isn't reused (${error.message}); every ZIP is downloaded`);
    return null;
  }
}

async function request(url, headers) {
  const response = await fetch(url, { headers: { "User-Agent": "queryeer-plugin-catalog", ...headers } });
  if (!response.ok) {
    throw new Error(`GET ${url} answered HTTP ${response.status}`);
  }
  return response;
}

function parseArgs(args) {
  const parsed = {};
  for (let i = 0; i < args.length; i++) {
    const name = { "--repo": "repo", "--previous": "previous", "--out": "out" }[args[i]];
    if (!name || args[i + 1] === undefined) {
      fail("Usage: generate-catalog.mjs [--repo <owner/name>] [--previous <url | file>] [--out <file>]");
    }
    parsed[name] = args[++i];
  }
  return parsed;
}

function fail(message) {
  console.error(message);
  process.exit(1);
}
