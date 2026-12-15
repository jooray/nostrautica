# Vendored dependencies

These are **committed, pre-built** copies of third-party packages that cannot be consumed
from npm as-is. They exist so `pnpm install --frozen-lockfile` (used by the deploy hook) and
the app/coordinator builds work from the committed files alone — no git submodule init, no
extra build step at install time.

See `docs/MARMOT-GROUP-CHAT.md`, "Library: vendored marmot-ts and the 0x8009 flag day".

## Packages

- **`marmot-ts/`** — `@internet-privacy/marmot-ts`, built directly from clean upstream
  [`marmot-protocol/marmot-ts`](https://github.com/marmot-protocol/marmot-ts) tag
  **`v0.10.0`** (fork dropped). The exact commit (and the bundled ts-mls 2.0.0
  commit) is recorded in `marmot-ts/package.json` under `"vendoredFrom"` — that field, not
  this README, is the pin. At the time of writing: `000879e` (`v0.10.0`, `ts-mls`
  `186a0a7`).

  Why we dropped the `jooray/marmot-ts` fork:
  - Issue `#100` (64-hex `d` slot validation) was closed in `v0.10.0`.
  - PR `#121` (`connectAll()` reconnect retry) is superseded by `v0.10.0`'s live-group
    redesign (`#watchRoute` retries failed connects and ended subscriptions automatically).
  - PR `#94` (extra kind-30443 tag cross-checks in `proposeInviteUser`) remains open
    upstream; `v0.10.0` still validates the decoded KeyPackage's account identity proof
    and group requirements (`validateKeyPackageAccountIdentityProof` +
    `missingGroupRequirements`), and nothing in Nostrautica imports PR `#94`'s symbols.

  What `v0.10.0` changed and how we meet it:
  - Typed `MarmotDatabase` replaces the v0.9 KV stores and `historyFactory`: the app uses
    marmot-ts's `indexedDBDatabase` (with a one-time `migrateV09Database()` pass from the
    legacy `nostrautica-marmot` KV store on first open), and the coordinator uses an
    encrypted-at-rest `MarmotDatabase` over its existing NIP-44-protected `marmot_kv` table
    (with a lazy one-time `migrateV09Database()` pass on first open, no SQLite schema bump).
  - Live groups (`groups.connect(id)` / `groups.disconnect(id)`) replace connection handles.
  - `group.store.getTimeline()` replaces `group.history.queryRumors()`; `getGroupMemberPubkeys`
    replaces `getGroupMembers`.
  - Bundled `ts-mls` upgraded to `2.0.0` (`186a0a7`). Our two WebCrypto probe patches
    (`0001` / `0002` below) are still needed because `ts-mls 2.0.0` still assumes Ed25519
    and X25519 WebCrypto support whenever `crypto.subtle` exists.

  State written by the 0.9.0 pin was loaded and operated on by this build (coordinator
  SQLite group state and a member's SQLite stores, the app's stores persisted with
  structured clone as IndexedDB keeps them): members joined from an old unused
  KeyPackage, an old undecrypted `received` gift wrap and an old `unread` Welcome; old
  members followed new commits and read new messages; spent old KeyPackages rotated;
  old history stayed readable.

  The 0.9.0 pin: 0.9.0 itself added only reactive UI snapshots
  (`MarmotGroup.snapshot`/`watch()`, a
  `changed` and a `disposed` event, `groups.watch({ includeStateChanges })`); no wire,
  MLS, event-kind or stored-state change, and the bundled ts-mls is the same `57a732c`.
  State written by the 0.8.0 pin (coordinator SQLite group state, member stores, stored
  KeyPackages) was loaded, committed on and messaged through by this build.

  `#83` (encrypted media v2, `0x800b`) is no longer carried: 0.8.0 ships its own, and it was
  checked to be wire-identical to ours (same policy bytes for the same policy, each decodes the
  other's, a file encrypted by either decrypts with the other, and both pass MDK's
  `media-v2-rust.json` fixture). Unlike our fork, 0.8.0 adds no media policy to a new group
  unless asked, so the coordinator passes `encryptedMedia` itself (`NEW_ROOM_MEDIA_ENDPOINTS`
  in `coordinator/src/chat/mls.ts`): every room keeps requiring `0x800b`, as MDK groups do.

  When `#94` and `#121` are merged, vendor upstream directly (`--repo
  https://github.com/marmot-protocol/marmot-ts.git --ref <tag>`) and drop the fork. Earlier
  pins are kept as branches on the fork: `nostrautica-vendor-0.9.0` (v0.9.0 + #94 + #121,
  `039016c`), `nostrautica-vendor-0.8.0` (v0.8.0 + #94 + #121, `e8250fc`),
  `nostrautica-vendor` (v0.7.0 + #83 + #94, `7c2725d`) and
  `nostrautica-vendor-pre-0.7.0` (`0ab8336`). The PR list is
  `gh pr list --repo marmot-protocol/marmot-ts --author jooray`.

  0.8.0's network contract (docs/client/network.md upstream): `request` must reject when a
  relay fails, closes the request or times out, because a resolved page advances a persisted
  per-relay backfill cursor. The app's adapter (`app/src/lib/chat/network.ts`) rejects unless
  every relay asked sent EOSE. The coordinator never calls `connect`/`connectAll`, so its
  adapter is unaffected.

  0.7.0 reads state the previous pin wrote (coordinator SQLite and app IndexedDB groups,
  stored KeyPackages, including ones published under a `web-` slot); this was checked by
  writing state with the old build and operating on it with the new one. Its one break that
  touched us: KeyPackage slot ids (`clientId` / `d`) must be 64 lowercase hex. The app
  migrates its old `web-<16 hex>` slot once (`identity.ts` `ensureClientId`, then
  `MarmotChat.retireLegacyKeyPackageSlot` deletes the old address), and the coordinator
  persists a random slot in `marmot_kv` (`coordinatorKeyPackageSlot`).

  This generation produces the **current Marmot profile**: KeyPackages and leaves carry the
  `marmot.member.account-identity-proof.v2` component (**0x8009**, a kind-450 event signed by
  the client's own `signEvent`), and groups are classified by that profile. That is what
  White Noise / MDK (0.11+) require, and it is NOT wire-compatible with the previous vendored
  0.6.0 (`2f60dbb`), which emitted the legacy 0xF2F1 proof. Groups and KeyPackages from that
  generation are retired on upgrade (see that MARMOT-GROUP-CHAT section).

  Upstream's build bundles its ts-mls fork (`hzrd149/ts-mls`, a git submodule) into
  `lib/vendor/ts-mls` with specifiers rewritten, so there is no separate ts-mls package any
  more: import MLS types/primitives from `@internet-privacy/marmot-ts/mls`.

Pure TypeScript (no WASM). All *other* dependencies (`@noble/*`, `@hpke/*`, `@scure/base`,
`applesauce-*`, `@noble/post-quantum`, …) are ordinary published packages resolved normally.
`marmot-ts/package.json` declares upstream's optional crypto peers as real dependencies
(the bundled ts-mls imports them dynamically) plus `@hpke/dhkem-x25519` for our X25519 patch.

## Re-vendoring (one command)

```sh
node scripts/vendor-marmot.mjs                          # jooray/marmot-ts@nostrautica-vendor-master-b795617
node scripts/vendor-marmot.mjs --ref <branch|tag|sha>
node scripts/vendor-marmot.mjs --repo <url> --ref <ref>
node scripts/vendor-marmot.mjs --src <clean local checkout>
```

It clones (with the `ts-mls` submodule), runs upstream's `pnpm install --frozen-lockfile` +
`pnpm run build`, replaces `marmot-ts/lib` with the build (no sourcemaps), applies every
`patches/*.patch` (failing if one does not apply), regenerates `marmot-ts/package.json`
(exports rewritten to `lib/`, the `vendoredFrom` pin), copies both upstream `LICENSE` files,
rewrites `INTEGRITY.sha256`, and runs `pnpm install`. Then read
`git diff --stat packages/vendor`, run `pnpm check` and the chat e2e tier, and commit.

Treat every bump as a mini-audit (marmot-ts is alpha; ts-mls is a from-scratch TS MLS), and
check `docs/MARMOT-GROUP-CHAT.md` if the bump changes the wire profile again.

## Carried patches (`patches/`, applied by the script)

Grep for `NOSTRAUTICA PATCH` to find them in `lib/`:

- **`0001-ts-mls-ed25519-webcrypto-probe.patch`** —
  `lib/vendor/ts-mls/crypto/implementation/default/makeNobleSignatureImpl.js`: the Ed25519
  WebCrypto path is gated on a real capability probe, not on `crypto.subtle` existing.
  Upstream chooses WebCrypto whenever `subtle` is defined, but Chromium/WebView < 137
  (Firefox < 129, Safari < 17) has WebCrypto without Ed25519 and throws
  `Algorithm: Unrecognized name`, making MLS key-package creation impossible on those
  browsers. The patch probes (`importKey` of a raw public key) and falls through to the
  existing pure-JS `@noble/curves` branch when unsupported.
- **`0002-ts-mls-x25519-webcrypto-probe.patch`** —
  `lib/vendor/ts-mls/crypto/implementation/default/makeDhKem.js`: same class of fix for the
  X25519 KEM (WebCrypto-only upstream; unsupported in Chromium/WebView < 133): probe, then
  fall back to the pure-JS `@hpke/dhkem-x25519`.

Regression coverage: `packages/app/src/lib/chat/mls-crypto-fallback.test.ts` (stubs
`crypto.subtle` to reject both algorithm names; fails if either fallback is lost).

When upstream changes one of these files the patch stops applying and the script fails;
regenerate the patch against the new upstream file (`diff -u`) rather than hand-editing `lib/`.

## Layout conventions

- Built JS + `.d.ts` live under **`lib/`**, not `dist/` — the repo `.gitignore` excludes
  `dist/` at every level, so a `dist/` here would be silently untracked.
- Only upstream's export map is exposed (`.`, `./mls`, `./client`, `./core`, `./engine`,
  `./audit`, `./extra`, `./utils`). There is no `./lib/*` deep-import escape hatch any more:
  the proposal builders the coordinator needs are exported as `Proposals` from `./client`.
- The package is `private` and joined to the workspace via `pnpm-workspace.yaml`
  (`packages/vendor/*`). `app`/`coordinator` depend on `@internet-privacy/marmot-ts:
  workspace:*`.

## Integrity manifest

`INTEGRITY.sha256` records a SHA-256 for every file under `marmot-ts/lib/` and for
`marmot-ts/package.json`, whose `exports` map decides which of those modules an import
loads (the lockfile does not cover it), and `node scripts/vendor-manifest.mjs --check`
runs in the release gate.

This does **not** prove the bytes match an upstream build. The re-vendor script makes the
build repeatable from a pinned commit, but the output still depends on the toolchain
upstream's lockfile resolves, so it is not byte-reproducible across machines. What the
manifest does is make a change to these bytes impossible to land unnoticed — this is the
MLS engine and the Marmot layer over it, committed as ~480 files of built output, the single
most valuable place to hide something and the least likely directory to be read in review.

`vendor-marmot.mjs` rewrites the manifest itself. A `--check` failure in CI outside a
deliberate re-vendor is a change nobody announced: read the diff before anything else.

## Licences

`marmot-ts/LICENSE` (marmot-ts) and `marmot-ts/lib/vendor/ts-mls/LICENSE` (ts-mls) are copied
from the upstream repositories at the vendored commit by the re-vendor script.
