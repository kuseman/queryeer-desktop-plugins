// Whether a release's Maven artifacts are on Maven Central, all or none: release-plugin.yml and
// recover-maven-release.yml check it before uploading, since Central's coordinates are immutable.
//   node shared/scripts/maven-central-state.mjs <groupId:artifactId:version>...
// One deployment can hold several plugins' APIs, each at its plugin's version. Prints the state and, with
// GITHUB_OUTPUT set, writes state=published|missing and published=true|false. Fails when only some are there, or when
// Central gives another answer than found or not found.
// MAVEN_CENTRAL_BASE_URL overrides https://repo1.maven.org/maven2 (for tests).
import { appendFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const COORDINATES = /^[^:\s]+:[^:\s]+:[^:\s]+$/;

/** HTTP status of the artifact's POM on Central: 200 when it is published, 404 when not. */
export async function artifactStatus(baseUrl, coordinates, fetchImpl = fetch) {
  const [groupId, artifactId, version] = coordinates.split(":");
  const url = `${baseUrl}/${groupId.replace(/\./g, "/")}/${artifactId}/${version}/${artifactId}-${version}.pom`;
  try {
    const response = await fetchImpl(url, { method: "HEAD", signal: AbortSignal.timeout(30_000) });
    return response.status;
  } catch (error) {
    throw new Error(`Could not query Maven Central for ${coordinates}: ${error.message}`);
  }
}

/** "published" when every artifact is there, "missing" when none is; throws otherwise. */
export async function releaseState(baseUrl, artifacts, fetchImpl = fetch) {
  const published = [];
  const missing = [];
  for (const coordinates of artifacts) {
    const status = await artifactStatus(baseUrl, coordinates, fetchImpl);
    if (status === 200) {
      published.push(coordinates);
    } else if (status === 404) {
      missing.push(coordinates);
    } else {
      throw new Error(`Maven Central returned HTTP ${status} for ${coordinates}. Refusing to publish with an unknown release state.`);
    }
  }
  if (missing.length === 0) {
    return { state: "published", published, missing };
  }
  if (published.length === 0) {
    return { state: "missing", published, missing };
  }
  throw new Error(
    `Maven Central has only part of this release. Published: ${published.join(" ")}. Missing: ${missing.join(" ")}. ` +
      "Refusing to publish immutable coordinates."
  );
}

async function main() {
  const artifacts = process.argv.slice(2).flatMap((arg) => arg.split(/\s+/)).filter(Boolean);
  if (artifacts.length === 0 || artifacts.some((coordinates) => !COORDINATES.test(coordinates))) {
    console.error("Usage: maven-central-state.mjs <groupId:artifactId:version>...");
    process.exit(1);
  }
  const baseUrl = (process.env.MAVEN_CENTRAL_BASE_URL || "https://repo1.maven.org/maven2").replace(/\/+$/, "");
  try {
    const { state } = await releaseState(baseUrl, artifacts);
    console.log(state === "published" ? `All ${artifacts.length} artifacts are on Maven Central.` : `None of the ${artifacts.length} artifacts is on Maven Central.`);
    if (process.env.GITHUB_OUTPUT) {
      appendFileSync(process.env.GITHUB_OUTPUT, `state=${state}\npublished=${state === "published"}\n`);
    }
  } catch (error) {
    console.error(`maven-central-state: ${error.message}`);
    process.exit(1);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main();
}
