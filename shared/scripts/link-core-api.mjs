// Links an unreleased @queryeer/api (core's packages/api, built) into the engine workspaces, which need a newer one
// than npm has. Only there: the other plugins keep the released @queryeer/api from the root node_modules. Until the
// version the engines need is published (RELEASE_0.28_TODO.md's switch list); `npm install` undoes it.
//
//   node shared/scripts/link-core-api.mjs ../queryeer-desktop/development/queryeer-desktop/packages/api
//
// Build core's API first (`npm run build:api` in core's queryeer-desktop folder): the package's exports point at dist/.
import { existsSync, lstatSync, mkdirSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = resolve(fileURLToPath(import.meta.url), "..", "..", "..");
const WORKSPACES = ["plugins/jdbc/api", "plugins/jdbc/frontend", "plugins/payloadbuilder/api", "plugins/payloadbuilder/frontend"];

const apiDir = resolve(process.argv[2] ?? fail("Usage: link-core-api.mjs <core's packages/api folder>"));
const manifestPath = join(apiDir, "package.json");
if (!existsSync(manifestPath) || JSON.parse(readFileSync(manifestPath, "utf8")).name !== "@queryeer/api") {
  fail(`${apiDir} is not the @queryeer/api package`);
}
if (!existsSync(join(apiDir, "dist"))) {
  fail(`${apiDir} has no dist/: build it first (npm run build:api in core)`);
}
const { version } = JSON.parse(readFileSync(manifestPath, "utf8"));

for (const workspace of WORKSPACES) {
  const scopeDir = join(repoRoot, workspace, "node_modules", "@queryeer");
  const link = join(scopeDir, "api");
  mkdirSync(scopeDir, { recursive: true });
  if (existsSync(link) || isLink(link)) {
    rmSync(link, { recursive: true, force: true });
  }
  // A junction on Windows needs no extra rights
  symlinkSync(apiDir, link, process.platform === "win32" ? "junction" : "dir");
  console.log(`${workspace}: @queryeer/api ${version} -> ${apiDir}`);
}

function isLink(path) {
  try {
    return lstatSync(path).isSymbolicLink();
  } catch {
    return false;
  }
}

function fail(message) {
  console.error(message);
  process.exit(1);
}
