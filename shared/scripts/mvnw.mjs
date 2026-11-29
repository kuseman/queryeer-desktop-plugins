// Runs the repository's Maven wrapper with the given arguments on any OS.
//   node shared/scripts/mvnw.mjs -pl plugins/mongodb/backend -am package
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = resolve(fileURLToPath(import.meta.url), "..", "..", "..");
const isWindows = process.platform === "win32";

function runWrapper(args) {
  // Through sh on Unix: a checkout made on Windows may lack the executable bit on mvnw
  const result = isWindows
    ? spawnSync(resolve(repoRoot, "mvnw.cmd"), args, { cwd: repoRoot, stdio: "inherit", shell: true })
    : spawnSync("sh", [resolve(repoRoot, "mvnw"), ...args], { cwd: repoRoot, stdio: "inherit" });
  return result.status ?? 1;
}

/** Whether the Maven the wrapper runs is already downloaded: <MAVEN_USER_HOME or ~/.m2>/wrapper/dists/apache-maven-<version>/<hash>/bin */
function wrapperMavenPresent() {
  const properties = readFileSync(join(repoRoot, ".mvn", "wrapper", "maven-wrapper.properties"), "utf8");
  const url = /^distributionUrl=(.+)$/m.exec(properties)?.[1]?.trim();
  if (!url) return true; // Not ours to check
  const name = url.slice(url.lastIndexOf("/") + 1).replace(/\.[^.]*$/, "").replace(/-bin$/, "");
  const dists = join(process.env.MAVEN_USER_HOME || join(homedir(), ".m2"), "wrapper", "dists", name);
  return existsSync(dists) && readdirSync(dists).some((hash) => existsSync(join(dists, hash, "bin")));
}

function sleep(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

// The wrapper fetches Maven itself from Maven Central, once, with no retry, and Central rate-limits CI runners. On a cold
// cache, fetch it first (`--version` runs no build) and retry that alone, so a failing build is never run twice.
if (!wrapperMavenPresent()) {
  const delays = [15_000, 30_000, 60_000, 120_000];
  for (let attempt = 0; ; attempt++) {
    if (runWrapper(["-B", "--version"]) === 0 && wrapperMavenPresent()) break;
    if (attempt === delays.length) {
      console.error("mvnw: could not download Maven; giving up");
      process.exit(1);
    }
    console.error(`mvnw: downloading Maven failed; retrying in ${delays[attempt] / 1000} s`);
    sleep(delays[attempt]);
  }
}

process.exit(runWrapper(["-B", ...process.argv.slice(2)]));
