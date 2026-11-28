// node --test shared/scripts/catalog-signature.test.mjs
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  catalogChanges,
  formatCatalogChanges,
  generateSigningKey,
  parseTrustedKeys,
  readSignedCatalog,
  readTrustedKeys,
  readVerifiedCatalog,
  signCatalog,
  verifyCatalog
} from "./catalog-signature.mjs";

const CATALOG = Buffer.from(`${JSON.stringify({ schemaVersion: 1, generatedAt: "2026-11-28T12:00:00.000Z", plugins: [] }, null, 2)}\n`);
const primary = generateSigningKey("catalog-2026-1");
const backup = generateSigningKey("catalog-2026-2");
const trusted = parseTrustedKeys({ keys: [primary.trustedKey, backup.trustedKey] });

describe("catalog signatures", () => {
  test("a catalog signed with the primary key verifies", () => {
    const signature = signCatalog(CATALOG, primary.privateKeyPem, "catalog-2026-1");
    assert.deepEqual(Object.keys(signature), ["keyId", "algorithm", "signature"]);
    assert.equal(signature.algorithm, "ed25519");
    assert.equal(verifyCatalog(CATALOG, signature, trusted), "catalog-2026-1");
  });

  test("a catalog signed with the backup key verifies, so the backup can take over", () => {
    const signature = signCatalog(CATALOG, backup.privateKeyPem, "catalog-2026-2");
    assert.equal(verifyCatalog(CATALOG, JSON.stringify(signature), trusted), "catalog-2026-2");
  });

  test("a changed catalog fails, even by one byte", () => {
    const signature = signCatalog(CATALOG, primary.privateKeyPem, "catalog-2026-1");
    const tampered = Buffer.from(CATALOG.toString().replace("2026-11-28", "2026-11-29"));
    assert.throws(() => verifyCatalog(tampered, signature, trusted), /doesn't match its content/);
  });

  test("a signature from another key under a trusted key id fails", () => {
    const other = generateSigningKey("catalog-2026-1");
    const signature = signCatalog(CATALOG, other.privateKeyPem, "catalog-2026-1");
    assert.throws(() => verifyCatalog(CATALOG, signature, trusted), /doesn't match its content/);
  });

  test("a signature from an unknown key id fails", () => {
    const other = generateSigningKey("someone-else");
    const signature = signCatalog(CATALOG, other.privateKeyPem, "someone-else");
    assert.throws(() => verifyCatalog(CATALOG, signature, trusted), /someone-else, which is not a trusted key/);
  });

  test("a missing or malformed signature fails", () => {
    assert.throws(() => verifyCatalog(CATALOG, "not json", trusted), /not JSON/);
    assert.throws(() => verifyCatalog(CATALOG, {}, trusted), /not \{ keyId, algorithm/);
    const signature = signCatalog(CATALOG, primary.privateKeyPem, "catalog-2026-1");
    assert.throws(() => verifyCatalog(CATALOG, { ...signature, algorithm: "rsa" }, trusted), /not \{ keyId, algorithm/);
  });

  test("no trusted keys trust nothing", () => {
    const signature = signCatalog(CATALOG, primary.privateKeyPem, "catalog-2026-1");
    assert.throws(() => verifyCatalog(CATALOG, signature, parseTrustedKeys({ keys: [] })), /not a trusted key/);
  });

  test("only Ed25519 keys sign or are trusted", () => {
    const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
    assert.throws(() => signCatalog(CATALOG, privateKey.export({ type: "pkcs8", format: "pem" }), "catalog-2026-1"), /not ed25519/);
    const publicKeyText = publicKey.export({ type: "spki", format: "der" }).toString("base64");
    assert.throws(() => parseTrustedKeys({ keys: [{ keyId: "ec", publicKey: publicKeyText }] }), /not ed25519/);
  });

  test("trusted keys need valid, unique key ids", () => {
    assert.throws(() => parseTrustedKeys({ keys: [primary.trustedKey, primary.trustedKey] }), /listed twice/);
    assert.throws(() => parseTrustedKeys({ keys: [{ ...primary.trustedKey, keyId: "Has Spaces" }] }), /not \{ keyId, publicKey \}/);
    assert.throws(() => generateSigningKey("Has Spaces"), /not lowercase/);
  });

  test("reads a signed catalog and its .sig from files", async () => {
    const dir = mkdtempSync(join(tmpdir(), "catalog-signature-"));
    try {
      const path = join(dir, "list.json");
      writeFileSync(path, CATALOG);
      writeFileSync(`${path}.sig`, JSON.stringify(signCatalog(CATALOG, primary.privateKeyPem, "catalog-2026-1")));
      const { bytes, signature } = await readSignedCatalog(path);
      assert.equal(verifyCatalog(bytes, signature, trusted), "catalog-2026-1");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("the committed trusted keys parse", () => {
    for (const [keyId, key] of readTrustedKeys()) {
      assert.equal(key.asymmetricKeyType, "ed25519", keyId);
    }
  });
});

describe("the previous catalog is reused only when signed", () => {
  const withCatalog = async (files, check) => {
    const dir = mkdtempSync(join(tmpdir(), "catalog-previous-"));
    try {
      const path = join(dir, "list.json");
      for (const [name, content] of Object.entries(files)) {
        writeFileSync(join(dir, name), content);
      }
      await check(path);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };
  const signed = JSON.stringify(signCatalog(CATALOG, primary.privateKeyPem, "catalog-2026-1"));

  test("a signed catalog is read", () =>
    withCatalog({ "list.json": CATALOG, "list.json.sig": signed }, async (path) => {
      const { catalog, keyId } = await readVerifiedCatalog(path, trusted);
      assert.equal(keyId, "catalog-2026-1");
      assert.equal(catalog.schemaVersion, 1);
    }));

  test("a missing catalog is reported as not published yet", () =>
    withCatalog({}, (path) => assert.rejects(readVerifiedCatalog(path, trusted), /No catalog at .* yet/)));

  test("an unsigned catalog is refused", () =>
    withCatalog({ "list.json": CATALOG }, (path) => assert.rejects(readVerifiedCatalog(path, trusted), /isn't signed/)));

  test("a changed catalog is refused", () =>
    withCatalog({ "list.json": `${CATALOG} `, "list.json.sig": signed }, (path) =>
      assert.rejects(readVerifiedCatalog(path, trusted), /doesn't match its content/)));

  test("a catalog signed by a key that is no longer trusted is refused", () =>
    withCatalog({ "list.json": CATALOG, "list.json.sig": signed }, (path) =>
      assert.rejects(readVerifiedCatalog(path, parseTrustedKeys({ keys: [backup.trustedKey] })), /not a trusted key/)));
});

describe("the changes to sign", () => {
  const entry = (version, sha256) => ({ version, url: `https://example.test/a-${version}.zip`, sha256, size: 10 });
  const catalog = (...versions) => ({ plugins: [{ id: "a", versions }] });

  test("lists added, changed and removed versions", () => {
    const changes = catalogChanges(catalog(entry("1.0.0", "a".repeat(64)), entry("0.9.0", "9".repeat(64))),
      catalog(entry("1.1.0", "b".repeat(64)), entry("1.0.0", "c".repeat(64))));
    assert.deepEqual(changes.added.map((change) => change.version), ["1.1.0"]);
    assert.deepEqual(changes.changed.map((change) => [change.version, change.previousSha256]), [["1.0.0", "a".repeat(64)]]);
    assert.deepEqual(changes.removed.map((change) => change.version), ["0.9.0"]);
  });

  test("without a verified previous catalog everything is new, and the summary says so", () => {
    const summary = formatCatalogChanges(null, catalog(entry("1.0.0", "a".repeat(64))));
    assert.match(summary, /No verified previous catalog/);
    assert.match(summary, /\*\*added\*\* a 1\.0\.0/);
  });

  test("an unchanged catalog has nothing to review", () => {
    assert.match(formatCatalogChanges(catalog(entry("1.0.0", "a".repeat(64))), catalog(entry("1.0.0", "a".repeat(64)))), /None/);
  });
});

describe("the command", () => {
  const script = fileURLToPath(new URL("./catalog-signature.mjs", import.meta.url));
  const run = (args, env = {}) => {
    const { CATALOG_SIGNING_KEY, CATALOG_SIGNING_KEY_ID, ...inherited } = process.env;
    return spawnSync(process.execPath, [script, ...args], { encoding: "utf8", env: { ...inherited, ...env } });
  };

  test("generate refuses to write the private key inside the repository", () => {
    const inRepo = join(dirname(script), "..", "..", "test-key-should-not-exist.pem");
    const result = run(["generate", "catalog-test-1", inRepo]);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /outside this repository/);
    assert.equal(existsSync(inRepo), false);
  });

  test("generate writes the private key outside the repository and prints only the public entry", () => {
    const dir = mkdtempSync(join(tmpdir(), "catalog-generate-"));
    try {
      const out = join(dir, "key.pem");
      const result = run(["generate", "catalog-test-1", out]);
      assert.equal(result.status, 0, result.stderr);
      assert.match(readFileSync(out, "utf8"), /BEGIN PRIVATE KEY/);
      assert.doesNotMatch(result.stdout, /PRIVATE KEY/);
      const entry = JSON.parse(result.stdout.trim().split("\n").at(-1));
      assert.equal(parseTrustedKeys({ keys: [entry] }).has("catalog-test-1"), true);
      assert.equal(run(["generate", "catalog-test-1", out]).status, 1, "an existing file is never overwritten");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("sign refuses an empty key and a key id the repository doesn't trust", () => {
    const empty = run(["sign", "list.json"]);
    assert.equal(empty.status, 1);
    assert.match(empty.stderr, /CATALOG_SIGNING_KEY is empty/);
    const untrusted = run(["sign", "list.json"], { CATALOG_SIGNING_KEY: primary.privateKeyPem, CATALOG_SIGNING_KEY_ID: "someone-else" });
    assert.equal(untrusted.status, 1);
    assert.match(untrusted.stderr, /"someone-else" is not in shared\/catalog-keys\.json/);
  });

  test("verify checks its options", () => {
    assert.match(run(["verify", "list.json", "--attempts", "0"]).stderr, /--attempts needs a whole number/);
    assert.match(run(["verify", "list.json", "--attempts"]).stderr, /--attempts needs a whole number/);
    assert.match(run(["verify", "list.json", "--expect-sha256", "abc"]).stderr, /--expect-sha256 needs 64 hex/);
    assert.match(run(["verify", "list.json", "--other"]).stderr, /Unknown option --other/);
  });

  test("verify fails when the catalog isn't the signed bytes", () => {
    const dir = mkdtempSync(join(tmpdir(), "catalog-verify-"));
    try {
      const path = join(dir, "list.json");
      writeFileSync(path, CATALOG);
      writeFileSync(`${path}.sig`, JSON.stringify(signCatalog(CATALOG, primary.privateKeyPem, "catalog-2026-1")));
      const result = run(["verify", path, "--expect-sha256", "0".repeat(64)]);
      assert.equal(result.status, 1);
      assert.match(result.stderr, /not the signed 0{64}/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
