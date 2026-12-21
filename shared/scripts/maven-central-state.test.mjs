// node --test shared/scripts/maven-central-state.test.mjs
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { releaseState } from "./maven-central-state.mjs";

const BASE = "https://central.example";

/** A fetch answering HEAD requests with the status for each artifact's POM URL. */
function central(statuses) {
  const requested = [];
  const fetchImpl = async (url, init) => {
    requested.push([init.method, url]);
    const artifactId = Object.keys(statuses).find((id) => url.includes(`/${id}/`));
    return { status: statuses[artifactId] ?? 404 };
  };
  return { fetchImpl, requested };
}

describe("releaseState", () => {
  test("published when every artifact is there, at its POM's path", async () => {
    const { fetchImpl, requested } = central({ a: 200, b: 200 });
    const result = await releaseState(BASE, ["com.example.x:a:1.2.0", "com.example.x:b:2.0.0"], fetchImpl);
    assert.equal(result.state, "published");
    assert.deepEqual(requested[0], ["HEAD", `${BASE}/com/example/x/a/1.2.0/a-1.2.0.pom`]);
  });

  test("missing when none is", async () => {
    const { fetchImpl } = central({});
    assert.equal((await releaseState(BASE, ["g:a:1.2.0", "g:b:1.2.0"], fetchImpl)).state, "missing");
  });

  test("refuses a partly published release and an unexpected answer", async () => {
    await assert.rejects(releaseState(BASE, ["g:a:1.2.0", "g:b:1.2.0"], central({ a: 200 }).fetchImpl), /only part of this release\. Published: g:a:1\.2\.0\. Missing: g:b:1\.2\.0/);
    await assert.rejects(releaseState(BASE, ["g:a:1.2.0"], central({ a: 500 }).fetchImpl), /HTTP 500 for g:a:1\.2\.0/);
  });
});
