// Signs and verifies the plugin catalog (catalog/list.json) with Ed25519. See specs/catalog-signing.md.
//
// Node built-ins only: the signing job runs it without `npm ci`, so no dependency runs next to the key.
//
//   node shared/scripts/catalog-signature.mjs generate <key-id> <private-key-out.pem>
//       Makes a key pair. Writes the private key (PEM) to the file, which must not exist and must be outside this
//       repository, and prints the public key's entry for shared/catalog-keys.json. Move the private key to the
//       password manager and delete the file.
//   node shared/scripts/catalog-signature.mjs sign <list.json>
//       Writes <list.json>.sig with the key in CATALOG_SIGNING_KEY (PEM) and its id in CATALOG_SIGNING_KEY_ID. Refuses
//       a key that shared/catalog-keys.json doesn't trust under that id.
//   node shared/scripts/catalog-signature.mjs verify <list.json | url> [--expect-sha256 <hex>] [--attempts <n>]
//       Verifies the catalog against <source>.sig and the trusted keys. With --expect-sha256 the catalog must also be
//       exactly those bytes; --attempts retries (30 seconds apart) while a just-deployed site still serves the old one.
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign, verify } from "node:crypto";
import { existsSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const SIGNATURE_ALGORITHM = "ed25519";
export const TRUSTED_KEYS_FILE = resolve(fileURLToPath(import.meta.url), "..", "..", "catalog-keys.json");

const REPO_ROOT = resolve(fileURLToPath(import.meta.url), "..", "..", "..");
const KEY_ID = /^[a-z0-9][a-z0-9.-]{0,63}$/;
const SHA256 = /^[0-9a-f]{64}$/;
const FETCH_TIMEOUT_MS = 30_000;

/**
 * The trusted public keys by key id, from shared/catalog-keys.json:
 * `{ "keys": [{ "keyId": "catalog-2026-1", "publicKey": "<base64 DER SubjectPublicKeyInfo>" }] }`.
 */
export function readTrustedKeys(path = TRUSTED_KEYS_FILE) {
  return parseTrustedKeys(JSON.parse(readFileSync(path, "utf8")));
}

export function parseTrustedKeys(document) {
  const keys = new Map();
  for (const entry of document?.keys ?? []) {
    if (!KEY_ID.test(entry?.keyId ?? "") || typeof entry.publicKey !== "string") {
      throw new Error(`Trusted key ${JSON.stringify(entry?.keyId)} is not { keyId, publicKey }`);
    }
    if (keys.has(entry.keyId)) {
      throw new Error(`Trusted key ${entry.keyId} is listed twice`);
    }
    const key = createPublicKey({ key: Buffer.from(entry.publicKey, "base64"), format: "der", type: "spki" });
    if (key.asymmetricKeyType !== SIGNATURE_ALGORITHM) {
      throw new Error(`Trusted key ${entry.keyId} is ${key.asymmetricKeyType}, not ${SIGNATURE_ALGORITHM}`);
    }
    keys.set(entry.keyId, key);
  }
  return keys;
}

/** The catalog's signature document, the content of list.json.sig. */
export function signCatalog(bytes, privateKeyPem, keyId) {
  if (!KEY_ID.test(keyId ?? "")) {
    throw new Error(`The signing key id ${JSON.stringify(keyId)} is not valid`);
  }
  const key = createPrivateKey(privateKeyPem);
  if (key.asymmetricKeyType !== SIGNATURE_ALGORITHM) {
    throw new Error(`The signing key is ${key.asymmetricKeyType}, not ${SIGNATURE_ALGORITHM}`);
  }
  return { keyId, algorithm: SIGNATURE_ALGORITHM, signature: sign(null, bytes, key).toString("base64") };
}

/**
 * Verifies the catalog's exact bytes against its signature document (the parsed list.json.sig or its text). Returns
 * the key id that signed it; throws when the signature is malformed, from an unknown key or doesn't match.
 */
export function verifyCatalog(bytes, signatureDocument, trustedKeys) {
  let document = signatureDocument;
  if (typeof document === "string" || Buffer.isBuffer(document)) {
    try {
      document = JSON.parse(document.toString());
    } catch {
      throw new Error("The catalog signature is not JSON");
    }
  }
  if (document?.algorithm !== SIGNATURE_ALGORITHM || typeof document.keyId !== "string" || typeof document.signature !== "string") {
    throw new Error(`The catalog signature is not { keyId, algorithm: "${SIGNATURE_ALGORITHM}", signature }`);
  }
  const key = trustedKeys.get(document.keyId);
  if (!key) {
    throw new Error(`The catalog is signed with ${document.keyId}, which is not a trusted key`);
  }
  if (!verify(null, bytes, key, Buffer.from(document.signature, "base64"))) {
    throw new Error(`The catalog's signature from ${document.keyId} doesn't match its content`);
  }
  return document.keyId;
}

/** A new key pair: the private key as PEM, and the public key's entry for catalog-keys.json. */
export function generateSigningKey(keyId) {
  if (!KEY_ID.test(keyId ?? "")) {
    throw new Error(`The key id ${JSON.stringify(keyId)} is not lowercase letters, digits, dots and dashes`);
  }
  const { privateKey, publicKey } = generateKeyPairSync(SIGNATURE_ALGORITHM);
  return {
    privateKeyPem: privateKey.export({ type: "pkcs8", format: "pem" }),
    trustedKey: { keyId, publicKey: publicKey.export({ type: "spki", format: "der" }).toString("base64") }
  };
}

/** The catalog's bytes and its signature document's text, from a file path or a URL. */
export async function readSignedCatalog(source) {
  if (/^https?:\/\//.test(source)) {
    const signatureUrl = new URL(source);
    signatureUrl.pathname += ".sig";
    const bytes = await fetchFresh(new URL(source), `No catalog at ${source} yet`);
    const signature = await fetchFresh(signatureUrl, `${signatureUrl.href} is missing: the catalog isn't signed`);
    return { bytes, signature: signature.toString("utf8") };
  }
  if (!existsSync(source)) {
    throw new Error(`No catalog at ${source} yet`);
  }
  if (!existsSync(`${source}.sig`)) {
    throw new Error(`${source}.sig is missing: the catalog isn't signed`);
  }
  return { bytes: readFileSync(source), signature: readFileSync(`${source}.sig`, "utf8") };
}

/** The catalog at source, parsed, only when its signature verifies; throws otherwise. */
export async function readVerifiedCatalog(source, trustedKeys) {
  const { bytes, signature } = await readSignedCatalog(source);
  const keyId = verifyCatalog(bytes, signature, trustedKeys);
  return { catalog: JSON.parse(bytes.toString("utf8")), keyId };
}

/**
 * What the next signature would change for readers: the plugin versions that are new, whose ZIP (url, sha256, size)
 * changed, or that are gone, compared with the previous signed catalog (null when there is none).
 */
export function catalogChanges(previous, current) {
  const versions = (catalog) => {
    const byKey = new Map();
    for (const plugin of catalog?.plugins ?? []) {
      for (const entry of plugin.versions ?? []) {
        byKey.set(`${plugin.id} ${entry.version}`, { id: plugin.id, version: entry.version, url: entry.url, sha256: entry.sha256, size: entry.size });
      }
    }
    return byKey;
  };
  const before = versions(previous);
  const after = versions(current);
  const added = [];
  const changed = [];
  for (const [key, entry] of after) {
    const earlier = before.get(key);
    if (!earlier) {
      added.push(entry);
    } else if (earlier.url !== entry.url || earlier.sha256 !== entry.sha256 || earlier.size !== entry.size) {
      changed.push({ ...entry, previousSha256: earlier.sha256 });
    }
  }
  const removed = [...before].filter(([key]) => !after.has(key)).map(([, entry]) => entry);
  return { added, changed, removed };
}

/** catalogChanges as Markdown, for the job summary the maintainer reads before approving the signature. */
export function formatCatalogChanges(previous, current) {
  const { added, changed, removed } = catalogChanges(previous, current);
  const lines = ["### Changes to sign", ""];
  if (!previous) {
    lines.push("**No verified previous catalog:** every entry is new. Review all of them.", "");
  }
  if (added.length + changed.length + removed.length === 0) {
    lines.push("None: the catalog lists the same ZIPs as the published one.");
  }
  for (const entry of added) {
    lines.push(`- **added** ${entry.id} ${entry.version}: sha256 \`${entry.sha256}\`, ${entry.size} bytes, ${entry.url}`);
  }
  for (const entry of changed) {
    lines.push(`- **CHANGED** ${entry.id} ${entry.version}: sha256 \`${entry.previousSha256}\` → \`${entry.sha256}\`, ${entry.url}`);
  }
  for (const entry of removed) {
    lines.push(`- **removed** ${entry.id} ${entry.version}`);
  }
  return `${lines.join("\n")}\n`;
}

// A just-deployed site may serve a cached copy without a query string
async function fetchFresh(url, notFound) {
  const fresh = new URL(url);
  fresh.searchParams.set("t", String(Date.now()));
  const response = await fetch(fresh, {
    headers: { "User-Agent": "queryeer-plugin-catalog" },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS)
  });
  if (response.status === 404) {
    throw new Error(notFound);
  }
  if (!response.ok) {
    throw new Error(`GET ${url.href} answered HTTP ${response.status}`);
  }
  return Buffer.from(await response.arrayBuffer());
}

function isInside(directory, path) {
  const fromDirectory = relative(directory, path);
  return fromDirectory === "" || (!fromDirectory.startsWith("..") && !isAbsolute(fromDirectory));
}

function parseVerifyOptions(options) {
  const parsed = { attempts: 1 };
  for (let i = 0; i < options.length; i++) {
    const option = options[i];
    const value = options[i + 1];
    if (option === "--expect-sha256") {
      if (!SHA256.test(value?.toLowerCase() ?? "")) {
        throw new Error(`--expect-sha256 needs 64 hex characters, not ${JSON.stringify(value)}`);
      }
      parsed.expectSha256 = value.toLowerCase();
    } else if (option === "--attempts") {
      if (!/^[1-9]\d*$/.test(value ?? "")) {
        throw new Error(`--attempts needs a whole number of at least 1, not ${JSON.stringify(value)}`);
      }
      parsed.attempts = Number(value);
    } else {
      throw new Error(`Unknown option ${option}`);
    }
    i++;
  }
  return parsed;
}

async function main(args) {
  const [command, ...rest] = args;
  if (command === "generate" && rest.length === 2) {
    const [keyId, out] = rest;
    const outPath = resolve(out);
    // A private key in the working tree is one `git add -A` away from being published
    if (isInside(REPO_ROOT, outPath)) {
      throw new Error(`Write the private key outside this repository, not to ${outPath}`);
    }
    const { privateKeyPem, trustedKey } = generateSigningKey(keyId);
    if (!existsSync(dirname(outPath))) {
      throw new Error(`The folder ${dirname(outPath)} doesn't exist`);
    }
    writeFileSync(outPath, privateKeyPem, { flag: "wx", mode: 0o600 });
    console.log(`Wrote the private key to ${outPath}. Keep it in the password manager, then delete the file.`);
    console.log("Its entry for shared/catalog-keys.json (and Queryeer's copy):");
    console.log(JSON.stringify(trustedKey));
    return;
  }
  if (command === "sign" && rest.length === 1) {
    const [catalogPath] = rest;
    const keyId = process.env.CATALOG_SIGNING_KEY_ID;
    if (!process.env.CATALOG_SIGNING_KEY) {
      throw new Error("CATALOG_SIGNING_KEY is empty: run this in the catalog-signing environment, which has the key");
    }
    const trustedKeys = readTrustedKeys();
    // A key the readers don't trust would publish a catalog none of them accepts
    if (!trustedKeys.has(keyId ?? "")) {
      throw new Error(`CATALOG_SIGNING_KEY_ID ${JSON.stringify(keyId)} is not in shared/catalog-keys.json, which trusts ${[...trustedKeys.keys()].join(", ") || "no keys yet"}`);
    }
    const bytes = readFileSync(catalogPath);
    const document = signCatalog(bytes, process.env.CATALOG_SIGNING_KEY, keyId);
    try {
      verifyCatalog(bytes, document, trustedKeys);
    } catch {
      throw new Error(`CATALOG_SIGNING_KEY is not the private key of ${keyId} in shared/catalog-keys.json`);
    }
    writeFileSync(`${catalogPath}.sig`, `${JSON.stringify(document, null, 2)}\n`);
    console.log(`Signed ${catalogPath} with ${document.keyId}`);
    return;
  }
  if (command === "verify" && rest.length >= 1) {
    const [source, ...options] = rest;
    const { expectSha256, attempts } = parseVerifyOptions(options);
    const trustedKeys = readTrustedKeys();
    for (let attempt = 1; ; attempt++) {
      try {
        const { bytes, signature } = await readSignedCatalog(source);
        const actualSha256 = createHash("sha256").update(bytes).digest("hex");
        if (expectSha256 && actualSha256 !== expectSha256) {
          throw new Error(`${source} has sha256 ${actualSha256}, not the signed ${expectSha256}`);
        }
        const keyId = verifyCatalog(bytes, signature, trustedKeys);
        console.log(`${source} (sha256 ${actualSha256}) is signed by ${keyId}`);
        return;
      } catch (error) {
        if (attempt >= attempts) {
          throw error;
        }
        console.log(`Attempt ${attempt}: ${error.message}; trying again in 30 seconds`);
        await new Promise((done) => setTimeout(done, 30_000));
      }
    }
  }
  throw new Error([
    "Usage:",
    "  catalog-signature.mjs generate <key-id> <private-key-out.pem>",
    "  catalog-signature.mjs sign <list.json>",
    "  catalog-signature.mjs verify <list.json | url> [--expect-sha256 <hex>] [--attempts <n>]"
  ].join("\n"));
}

if (process.argv[1] && realpathSync(fileURLToPath(import.meta.url)) === realpathSync(resolve(process.argv[1]))) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
