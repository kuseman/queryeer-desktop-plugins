# Catalog signing

Status: signing is live since 2026-11-28, and Queryeer's release verifies it from 0.25. Actions are pinned and permissions are read-only by default in both repositories, and Queryeer checks plugin ZIPs before extracting them (0.25). Queryeer reads and verifies it in the app, and checks ZIPs installed by hand against it, from 0.26 (queryeer-desktop#239). What is left is the third-party trust model. Tracked in queryeer-desktop#234 (Queryeer's side) and #14 (this repository's side).

## Why

Readers check each plugin ZIP against the sha256 and size in the [catalog](plugin-catalog.md). The catalog and the ZIPs come from the same place, this repository's Pages site and releases, so the hash proves the ZIP wasn't corrupted, not who published it. Anyone who can change both can swap a ZIP and its hash together, and Queryeer's release bundles that ZIP into signed installers. Plugins run with the user's privileges and can reach database credentials.

Signing the catalog makes Queryeer trust a plugin only if its catalog entry was signed by a key Queryeer already ships with. Signing proves who published a plugin, not that it is safe; sandboxing plugins is out of scope.

Where the catalog is read:

- **Queryeer Desktop's release** reads it to pick the plugins it bundles. Since 0.24 this is the only reader.
- **Queryeer** reads it in the app since 0.26, to offer updates and list plugins (queryeer-desktop#239); it uses the same verification.

## Keys

- **Algorithm:** Ed25519. `node:crypto` signs and verifies it, so neither side needs a new dependency.
- **Two key pairs from the start, each with a key id** (for example `catalog-2026-1` and `catalog-2026-2`):
  - **Primary:** its private key is kept in the password manager and in this repository as a secret of the `catalog-signing` environment. CI signs with it.
  - **Backup:** its private key is kept offline in the password manager only, never in CI.
  - Queryeer ships both public keys. If the primary key leaks, the catalog can be signed with the backup at once, without waiting for an app release.
- **Generate** each pair locally, never in CI, with the file outside the repository:
  ```bash
  node shared/scripts/catalog-signature.mjs generate catalog-2026-1 ~/catalog-2026-1.pem
  ```
  - It writes the private key (PKCS#8 PEM) to the file, which must not exist yet. It refuses a path inside this repository, and `.gitignore` ignores `*.pem` as a second guard.
  - It prints the public key's entry: `{"keyId": "...", "publicKey": "<base64 DER SubjectPublicKeyInfo>"}`. Add it to [`shared/catalog-keys.json`](../shared/catalog-keys.json) and to Queryeer's copy before the key signs anything.
  - The private PEM goes to the password manager (and, for the primary, the environment secret). Delete the file afterwards.
  - An Ed25519 private key is 32 bytes, so the PEM is about 120 characters. That is expected: it is about as strong as RSA 3072.
- **The trusted public keys:**
  - `shared/catalog-keys.json` in this repository holds both, for signing and verifying here. Signing refuses a key that isn't trusted under its key id, so CI can't publish a catalog the readers reject.
  - Queryeer ships its own copy. A key is trusted by a reader only once that reader has it.

### The `catalog-signing` environment

- Settings → Environments → `catalog-signing`:
  - required reviewer: the maintainer;
  - deployment branches: `master` only;
  - secret `CATALOG_SIGNING_KEY`: the primary private PEM;
  - variable `CATALOG_SIGNING_KEY_ID`: its key id. Not secret: it is published in every `list.json.sig`.
- Only the job that signs uses the environment. Without the reviewer gate the signature proves no more than "this repository's CI built it", since anyone who can push a workflow change could get anything signed. With it, every catalog publish waits for the maintainer's approval. Plugin releases are rare, so the approval costs little.
- **What an approval means:** "I reviewed the changes to sign". The build job has already finished when the sign job asks for approval, and its summary lists every plugin version that is added, changed or removed since the published signed catalog, with each ZIP's sha256 and URL.
  - Approve only changes you expect: the releases you just made. A **CHANGED** entry means a released ZIP was replaced, which the release workflow never does; don't approve it.
  - "No verified previous catalog" lists every entry. That is expected on the first signed publish, and after a rotation that removed the key the published catalog was signed with.
- Don't reuse this environment for npm or Maven publishing. npm's trusted publishers name their own workflow and environment and aren't affected by this one.

## Signing

- **What is signed:** the exact bytes of `catalog/list.json`, after it is generated.
- **Published next to it:** `catalog/list.json.sig`:
  ```json
  { "keyId": "catalog-2026-1", "algorithm": "ed25519", "signature": "<base64>" }
  ```
- **Where:** [publish-catalog.yml](../.github/workflows/publish-catalog.yml) runs four jobs:
  1. **build**, without the key: installs the dependencies, tests and generates the catalog, writes the changes to sign to its summary, and uploads `list.json` as an artifact.
  2. **sign**, the only job in the `catalog-signing` environment and the only one with the key. It waits for approval, then signs the uploaded `list.json` and uploads the Pages artifact.
     - It runs nothing but the checked-out signing script on Node's built-ins: no `npm ci`, and only actions pinned to a commit SHA. A compromised dependency or action tag in the build job never runs next to the key.
     - It signs what the build job produced. A compromised build could change the catalog, but not without the change showing in the summary the maintainer approves, and not get the key.
  3. **deploy** publishes to Pages.
  4. **verify** checks the published catalog (below).
  - The dispatch from `release-plugin.yml` then waits for approval before the catalog changes.
  - Never sign for pull requests or forks.
- **Previous entries are reused only from a signed catalog:** the generator reuses the published catalog's entries (so unchanged ZIPs aren't downloaded again) only when that catalog's signature verifies. Otherwise every ZIP is downloaded and read again, so an entry nobody signed is never signed now.
- **Verify after the deploy:** a job downloads the published `list.json` and `list.json.sig` (with a query string, past the site's cache) and verifies them with the public keys. The bytes must also have the signed catalog's sha256, so a site still serving the previous, validly signed catalog is retried, and a bad publish fails visibly.
- **Commands:** [`shared/scripts/catalog-signature.mjs`](../shared/scripts/catalog-signature.mjs) `generate`, `sign` and `verify`; `verify` also takes the published URL.
- **ZIPs:** each catalog entry keeps the ZIP's sha256 and size, so the catalog signature covers the ZIPs too. ZIPs are immutable: fixing one means publishing a new version.
- **No `expiresAt`:** an expiring catalog needs a scheduled re-sign, and a scheduled job can't pass the reviewer gate. A monotonic `generation` may come later for rollback protection; for release-time bundling, the release review below is enough.

## Queryeer Desktop

- **A verifier module** (for example `src/main/plugins/catalog-signature.ts`):
  - holds both public keys by key id;
  - verifies `list.json.sig` over the exact bytes of `list.json` before anything in it is parsed or trusted.
- **`bundle-plugins.mjs`:**
  - fetches `list.json.sig` along with the catalog;
  - a release fails when the signature is missing, invalid or from an unknown key;
  - local packaging may opt out, like `QUERYEER_SKIP_BUNDLED_PLUGINS`, and a release refuses the opt-out.
- **`readSource`:**
  - https only for remote sources (`file:` and local paths stay for local use and tests);
  - downloads are capped: a ZIP at the catalog's `size`, the catalog at a fixed limit.
- **Release review:** the bundled-plugins job summary marks which plugins changed since the previous release's lock.
- **Tests:**
  - a valid signature, the rotated (backup) key;
  - a tampered catalog, the wrong key, an unknown key id, a missing signature.

### Installing a ZIP by hand (since 0.26)

The app hashes the ZIP and looks up its id and version in the signed catalog:

| Outcome | When | What the app does |
|---|---|---|
| Verified | id, version and sha256 match a signed catalog entry | Installs; where it was downloaded from doesn't matter |
| Mismatch | id and version are in the catalog, the sha256 differs | Blocks the install: the file was changed |
| Unverified | not in the catalog (third-party plugin, dev build), or the catalog can't be fetched (offline) | Shows "Unverified source" with the id and sha256; installs only after the user confirms |

- **Ids** are compared as install folders compare them (trimmed, without case): a catalog plugin under an id spelled differently is a mismatch. A changed copy under a version the catalog doesn't have is unverified, so the dialog is what stands between it and the install; it shows the id, version and sha256, and only that file is installed.
- **Offline verification:** a detached `.sig` per ZIP, signed with the same keys, would let the app verify without the catalog. Add it only if offline installs turn out to matter.
- **Third-party publishers:** whether the maintainer signs them after review, or publishers get their own keys endorsed by ours (TUF-style delegation), is decided with the marketplace design.

## Rotation and revocation

- **Planned rotation:**
  1. Add the new public key to `shared/catalog-keys.json` and ship it in a Queryeer release.
  2. Once that release is out, sign with the new key: set the environment secret `CATALOG_SIGNING_KEY` to it and the variable `CATALOG_SIGNING_KEY_ID` to its id, then republish the catalog.
  3. Remove the old public key from `shared/catalog-keys.json` and from Queryeer in a later release.
- **Primary key leaked:**
  1. Remove the leaked public key from `shared/catalog-keys.json`. While it is listed, the generator would trust a previous catalog signed with it and reuse its entries, so someone with the leaked key could get forged entries signed again with the backup.
  2. Set the environment secret `CATALOG_SIGNING_KEY` to the backup key and `CATALOG_SIGNING_KEY_ID` to its id. Republish the catalog; it downloads every ZIP again, since the published catalog is no longer trusted.
  3. Release Queryeer without the leaked public key and with a new backup key.
  4. Make a new backup key pair, add its public key to `shared/catalog-keys.json`, and keep the private key offline.
- **Older Queryeer versions** keep trusting the keys they shipped with. Since only the release build reads the catalog until the marketplace exists, that matters only from the marketplace on.

## Also in #234 (no signing needed)

- **GitHub Actions pinned to commit SHAs** in both repositories (done), each with its release as a comment. `.github/dependabot.yml` proposes newer releases weekly; review them like code, since an action runs with the job's token and secrets.
- **Least-privilege permissions** (done): every workflow is read-only by default (`permissions: contents: read`), and a job that needs more asks for it.
- **Extraction limits** in Queryeer (done, 0.25; `src/main/plugins/safe-zip.ts`):
  - entry count, total and per-entry uncompressed size, counted while decompressing;
  - reject symlinks, special entries, absolute or drive-letter names, `..`, and names Windows can't create;
  - verify all of it before extracting, stage, then swap.

## Order

1. **This repository:**
   - the two key pairs and the `catalog-signing` environment;
   - signing in `publish-catalog.yml`, plus the verify step;
   - this document's runbook, checked against the real setup.
2. **Queryeer:** the verifier in `bundle-plugins.mjs`, and `readSource` hardening.
3. **Both:** action pinning and permissions, and extraction limits in Queryeer (done).
4. **The marketplace:** the same verifier in the app and the manual-install outcomes above are done in Queryeer 0.26 (queryeer-desktop#239). The third-party trust model is still open.
