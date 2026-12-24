/**
 * E2E orchestrator (§13.7 Option A). Brings up exactly the local infrastructure a
 * selected tier needs, health-probes each piece with a timeout, runs the tier's
 * Playwright specs, and ALWAYS tears everything down (signal-safe, no orphans).
 *
 * Tiers (each a superset of the previous):
 *   smoke        preview only — the static PWA loads, no relay/blossom.
 *   integration  + nak/relay + Blossom + HTTPS proxy (the record/upload path).
 *   chat         + a coordinator with the real Marmot admin bot (a provider double).
 *   full         everything above, all specs.
 *
 * Plus one non-spec mode:
 *   shots        the `chat` infrastructure, but instead of Playwright specs it runs
 *                e2e/screenshot-refresh.mjs once per locale to refresh the guides'
 *                images. Locales come from SHOT_LOCALES (default: every locale the
 *                app ships). It exists so the capture runs on the SAME stack the
 *                specs do: hand-starting the pieces is what produced the
 *                double-bound-port and stale-CSP failures this file was written to
 *                end, and the capture needs all of relay + Blossom + coordinator.
 *   landing      the same, running e2e/landing-shots.mjs: the landing page's own
 *                pictures (web/assets/screenshots/<lang>/), with invented people and
 *                real-looking match reasons from local-infra/landing-fixture.mjs.
 *
 * The defining property (audit D-11): if a selected tier's infrastructure can't
 * start or fails its health probe, SETUP FAILS LOUDLY (exit 1) — it is never a
 * silent Playwright skip. A tier that starts clean then runs its specs.
 *
 * Gotchas this encodes (CLAUDE.md "Local test infrastructure"):
 *   #1  PUBLIC_CSP_EXTRA_CONNECT is set on the `vite preview` process at RUN time
 *       (the preview server re-renders the CSP shell per request).
 *   #2  Blossom is fronted by an HTTPS proxy and BLOSSOM_PUBLIC_BASE_URL points at
 *       it, so the https-only media descriptor schema accepts upload URLs.
 *   #3  The relay prefers `nak serve` when nak is on PATH; otherwise it falls back
 *       to the in-repo in-memory relay. Only ONE relay ever binds 7777, and only
 *       ONE Blossom ever binds 3000 (no double-bind, §13.7).
 *
 * Usage:  node e2e/orchestrator.mjs <smoke|integration|chat|full> [-- <playwright args>]
 *         node e2e/orchestrator.mjs shots            (all shipped locales)
 *         node e2e/orchestrator.mjs landing          (the landing page's pictures)
 *         SHOT_LOCALES=de,es node e2e/orchestrator.mjs shots
 */
import { spawn, execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { createConnection } from "node:net";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { WebSocket } from "ws";
import { getPublicKey } from "nostr-tools/pure";
import { npubEncode } from "nostr-tools/nip19";
import { fileURLToPath } from "node:url";
import { dirname, join, resolve } from "node:path";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, "..");

const TIERS = ["smoke", "integration", "chat", "full", "shots", "landing"];
const argv = process.argv.slice(2);
const tier = argv[0];
const passthroughIdx = argv.indexOf("--");
const playwrightArgs = passthroughIdx >= 0 ? argv.slice(passthroughIdx + 1) : [];

if (!TIERS.includes(tier)) {
  console.error(`usage: node e2e/orchestrator.mjs <${TIERS.join("|")}> [-- <playwright args>]`);
  process.exit(2);
}

// Which infra each tier needs, and which spec dirs it runs.
const NEEDS = {
  smoke: { relay: false, blossom: false, coordinator: false },
  integration: { relay: true, blossom: true, coordinator: false },
  chat: { relay: true, blossom: true, coordinator: true },
  full: { relay: true, blossom: true, coordinator: true },
  shots: { relay: true, blossom: true, coordinator: true },
  landing: { relay: true, blossom: true, coordinator: true },
}[tier];
/** Screenshot mode: capture instead of running specs. */
const SHOTS = tier === "shots" || tier === "landing";
const SHOT_SCRIPT = tier === "landing" ? "landing-shots.mjs" : "screenshot-refresh.mjs";
const SHOT_LOCALES = (process.env.SHOT_LOCALES ?? "en,sk,cs,de,es")
  .split(",")
  .map((l) => l.trim())
  .filter(Boolean);
// Chat specs (tests/chat) run ONLY on the coordinator tiers — they need the Marmot
// admin bot the smoke/integration tiers never start (audit O8). The chat suite is a
// distinct spec dir, not the same smoke/integration specs the old chat tier re-ran.
const SPEC_DIRS =
  tier === "smoke"
    ? ["tests/smoke"]
    : NEEDS.coordinator
      ? ["tests/smoke", "tests/integration", "tests/chat"]
      : ["tests/smoke", "tests/integration"];

// Browser engines per tier (audit U18). Only the smoke tier is multi-engine —
// Firefox/WebKit are smoke-only projects (playwright.config.ts) so they never run
// the relay/coordinator tiers. The relay-bound tiers stay Chromium-only (its fake
// camera + local-network flags are what the record/join specs were written against).
const PROJECTS = tier === "smoke" ? ["chromium", "firefox", "webkit"] : ["chromium"];
const projectArgs = PROJECTS.flatMap((p) => ["--project", p]);

const PORTS = { preview: 4173, relay: 7777, blossom: 3000, proxy: 8443, wssRelay: 7778 };
const TLS_DIR = "/tmp/nostrautica-tls";
// The coordinator double's database and log: per RUN, not per tier (audit SB-64).
// A fixed /tmp path let two runs of the same tier share one database and one log,
// and the specs assert on that log. A fresh directory also makes "wipe the
// previous run's DB" unnecessary. Removed at teardown when the run passed; kept,
// with its path logged, when it failed, because the log is the first thing to read.
const RUN_DIR = NEEDS.coordinator ? mkdtempSync(join(tmpdir(), `nostrautica-e2e-${tier}-`)) : "";
const COORD_LOG = NEEDS.coordinator ? join(RUN_DIR, "coordinator.log") : "";
// The coordinator tiers need a `wss://` relay: the protocol keeps only wss relay
// tags in the 31600 config (SSRF hardening), and Marmot chat publishes its key
// package to `ctx.config.relays` ONLY. So chat/full front the nak relay with a
// self-signed wss proxy and point the app's config relays at it. Integration stays
// on plain ws (it never touches config-relay-only features like chat).
const WSS_RELAY = NEEDS.coordinator;
const RELAY_URL_FOR_APP = WSS_RELAY ? `wss://localhost:${PORTS.wssRelay}` : `ws://127.0.0.1:${PORTS.relay}`;
// A FIXED coordinator identity for the chat/full tiers so the specs know the npub to
// attach without scraping the double's stdout. Any 32-byte scalar < curve order works;
// this is a throwaway test key, never used off localhost.
const COORD_SK_HEX = "1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a";
const COORD_NPUB = npubEncode(getPublicKey(Buffer.from(COORD_SK_HEX, "hex")));

/** Children we started, torn down in reverse on exit. */
const children = [];
let tearingDown = false;

function log(msg) {
  console.log(`[e2e] ${msg}`);
}
function fail(msg) {
  console.error(`[e2e] SETUP FAILED: ${msg}`);
  teardown(1);
}

/**
 * Spawn a tracked infra child in its OWN process group (`detached: true`) so
 * teardown can signal the whole group — a `pnpm` wrapper does not forward
 * SIGTERM to the `vite`/`node` grandchild it spawns, and killing only the
 * wrapper would orphan the real server on its port (the exact "no orphans"
 * hazard, §13.7). Teardown kills `-pid` (the group).
 */
function spawnTracked(name, cmd, args, opts = {}) {
  const { infra = true, ...spawnOpts } = opts;
  const child = spawn(cmd, args, { detached: true, stdio: ["ignore", "inherit", "inherit"], ...spawnOpts });
  const entry = { name, child, exitedEarly: false };
  children.push(entry);
  child.on("exit", (code, signal) => {
    // A tracked INFRA process exiting before teardown is a setup failure (e.g.
    // EADDRINUSE) — record it so the health phase can fail LOUDLY instead of
    // limping on against a half-dead stack or, worse, a foreign server that
    // happens to hold the port. The Playwright runner (infra:false) is exempt:
    // its exit is the normal end of the run.
    if (infra && !tearingDown) {
      entry.exitedEarly = true;
      console.error(`[e2e] ${name} exited early (code ${code}, signal ${signal})`);
    }
  });
  return child;
}

/** SIGTERM a child's whole process group, falling back to the child itself. */
function killGroup(child, signal) {
  try {
    process.kill(-child.pid, signal); // negative pid = the process group
  } catch {
    try {
      child.kill(signal);
    } catch {
      /* already gone */
    }
  }
}

/**
 * Start a component only if it isn't already serving: probe first, reuse a
 * healthy existing instance (Playwright's reuseExistingServer philosophy — and
 * what keeps us from ever double-binding a port, §13.7), otherwise spawn + track.
 * Returns true if we started it (so the caller knows to fail on an early exit).
 */
async function ensureComponent(name, isUp, start) {
  if (await isUp()) {
    // Reusing is deliberate (no double-bind), but a reused relay keeps whatever
    // events an earlier run or experiment left in it, and the persona names are
    // constants across runs, so a stale instance can satisfy a roster assertion.
    // Make it visible, and refusable (audit SB-63).
    if (process.env.E2E_NO_REUSE === "1") {
      fail(`${name} is already running and E2E_NO_REUSE=1: stop it (or unset E2E_NO_REUSE) and re-run`);
      return false;
    }
    log(`reusing an ALREADY-RUNNING ${name}, not one this run started; its state may predate this run (E2E_NO_REUSE=1 refuses)`);
    return false;
  }
  start();
  return true;
}

/** True if any tracked child has exited before teardown (a startup failure). */
function anyChildDied() {
  const dead = children.find((c) => c.exitedEarly);
  if (dead) fail(`${dead.name} exited during startup (see the error above)`);
  return !!dead;
}

function teardown(code) {
  if (tearingDown) return;
  tearingDown = true;
  if (RUN_DIR) {
    if (code === 0) rmSync(RUN_DIR, { recursive: true, force: true });
    else log(`kept the coordinator double's db + log for inspection: ${RUN_DIR}`);
  }
  const alive = children.filter((c) => c.child.exitCode === null && c.child.signalCode === null);
  for (const { name, child } of alive.reverse()) {
    killGroup(child, "SIGTERM");
    log(`stopped ${name}`);
  }
  // Escalate to SIGKILL for anything that ignored SIGTERM, then hard-exit so no
  // orphan (server on a bound port) ever lingers into the next run. These timers
  // MUST NOT be unref'd — an unref'd timer lets Node drain the loop and exit 0
  // before process.exit(code) runs, swallowing a failing test's exit code.
  setTimeout(() => {
    for (const { child } of children) {
      if (child.exitCode === null && child.signalCode === null) killGroup(child, "SIGKILL");
    }
    setTimeout(() => process.exit(code), 200);
  }, 1500);
}

for (const sig of ["SIGINT", "SIGTERM"]) {
  process.on(sig, () => {
    console.error(`[e2e] received ${sig} — tearing down`);
    teardown(130);
  });
}

// ── health probes ─────────────────────────────────────────────────────────────
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function pollUntil(label, fn, { timeoutMs = 30_000, intervalMs = 400 } = {}) {
  const deadline = Date.now() + timeoutMs;
  let lastErr;
  while (Date.now() < deadline) {
    try {
      if (await fn()) return true;
    } catch (e) {
      lastErr = e;
    }
    await sleep(intervalMs);
  }
  fail(`${label} not healthy within ${timeoutMs}ms${lastErr ? ` (${lastErr.message ?? lastErr})` : ""}`);
  return false;
}

function tcpOpen(port) {
  return new Promise((res) => {
    const s = createConnection({ port, host: "127.0.0.1" }, () => {
      s.destroy();
      res(true);
    });
    s.on("error", () => res(false));
    s.setTimeout(2000, () => {
      s.destroy();
      res(false);
    });
  });
}

function httpOk(url, { https = false } = {}) {
  return new Promise((res) => {
    const req = (https ? httpsRequest : httpRequest)(
      url,
      { method: "GET", rejectUnauthorized: false, timeout: 3000 },
      (r) => {
        r.resume();
        // Any non-5xx answer means the server is up (Blossom answers 404 at "/").
        // A 5xx does not: the https proxy answers 502 when its backend is down,
        // which is precisely the "not healthy" this probe exists to catch.
        res(r.statusCode !== undefined && r.statusCode < 500);
      },
    );
    req.on("error", () => res(false));
    req.on("timeout", () => {
      req.destroy();
      res(false);
    });
    req.end();
  });
}

function wsOpen(url) {
  return new Promise((res) => {
    // Accept the wss proxy's self-signed cert (dev-only).
    const ws = new WebSocket(url, url.startsWith("wss:") ? { rejectUnauthorized: false } : undefined);
    const t = setTimeout(() => {
      ws.terminate();
      res(false);
    }, 3000);
    ws.on("open", () => {
      clearTimeout(t);
      ws.close();
      res(true);
    });
    ws.on("error", () => {
      clearTimeout(t);
      res(false);
    });
  });
}

// ── build ───────────────────────────────────────────────────────────────────
function haveBinary(bin) {
  return spawnSync("sh", ["-c", `command -v ${bin}`], { stdio: "ignore" }).status === 0;
}

function build() {
  if (process.env.E2E_SKIP_BUILD === "1") {
    log("E2E_SKIP_BUILD=1 — skipping build (the existing build MUST already point at local infra)");
    return;
  }
  // The local preview build MUST NOT carry BASE_PATH=/app — the specs use "/#/".
  const env = { ...process.env };
  delete env.BASE_PATH;
  // Point the app's own default relays + Blossom at the local stack at BUILD
  // time (relays.ts reads these VITE_* vars via import.meta.env), so the event
  // the specs create lives there. Relays named in other users' data (10050 DM
  // inboxes, relay hints) are still contacted; that is fine. Only the relay
  // tiers need it; the smoke build talks to nothing.
  if (NEEDS.relay) {
    // On coordinator tiers this is the wss proxy (config-relay chat needs wss); on
    // integration it's the plain ws relay.
    env.VITE_NOSTRAUTICA_RELAYS = RELAY_URL_FOR_APP;
    env.VITE_NOSTRAUTICA_BLOSSOM = `https://localhost:${PORTS.proxy}`;
  }
  log(`building the app (BASE_PATH unset${NEEDS.relay ? ", relay/blossom → local" : ""})…`);
  execFileSync("pnpm", ["--filter", "@nostrautica/app", "build"], {
    cwd: REPO_ROOT,
    env,
    stdio: "inherit",
  });
  if (NEEDS.coordinator) {
    log("building the coordinator (chat/full tier)…");
    execFileSync("pnpm", ["--filter", "@nostrautica/coordinator", "build"], {
      cwd: REPO_ROOT,
      stdio: "inherit",
    });
  }
}

// ── infra ─────────────────────────────────────────────────────────────────────
/**
 * True when the shared cert exists and stays valid for at least another day.
 * The cert is made with `-days 7` and reused across runs, and /tmp can outlive
 * that: an expired cert still "works" only because the browser ignores HTTPS
 * errors and the coordinator double runs with NODE_TLS_REJECT_UNAUTHORIZED=0,
 * so tightening either would fail the whole chat tier with a TLS error that
 * names no cause (audit SB-64). `openssl x509 -checkend` exits non-zero when the
 * cert expires within the window.
 */
function tlsCertUsable() {
  if (!existsSync(`${TLS_DIR}/key.pem`) || !existsSync(`${TLS_DIR}/cert.pem`)) return false;
  const r = spawnSync("openssl", ["x509", "-checkend", "86400", "-noout", "-in", `${TLS_DIR}/cert.pem`], {
    stdio: "ignore",
  });
  return r.status === 0;
}

function ensureTlsCert() {
  if (tlsCertUsable()) return;
  mkdirSync(TLS_DIR, { recursive: true });
  log("generating a throwaway self-signed TLS cert for the Blossom proxy (none, or expiring within 24h)…");
  execFileSync(
    "openssl",
    [
      "req", "-x509", "-newkey", "rsa:2048", "-nodes",
      "-keyout", `${TLS_DIR}/key.pem`, "-out", `${TLS_DIR}/cert.pem`,
      "-days", "7", "-subj", "/CN=localhost",
    ],
    { stdio: "ignore" },
  );
}

function startRelay() {
  // Prefer `nak serve` (gotcha #3), but honor an explicit override and fall back
  // to the purpose-built in-repo relay when nak isn't on PATH. Set
  // E2E_RELAY_IMPL=local to force the in-repo relay (its filter/fan-out semantics
  // are exactly what the multi-round-trip specs were written against).
  const impl = process.env.E2E_RELAY_IMPL;
  const useNak = impl === "nak" || (impl !== "local" && haveBinary("nak"));
  if (useNak) {
    log("relay: nak serve (gotcha #3)");
    spawnTracked("relay(nak)", "nak", ["serve", "--port", String(PORTS.relay)]);
  } else {
    log("relay: in-repo in-memory relay");
    spawnTracked("relay(local)", "node", [resolve(HERE, "local-infra/relay.mjs"), String(PORTS.relay)]);
  }
}

function startBlossom() {
  // Gotcha #2: the returned upload URLs must be the https proxy origin.
  const blossomEnv = { ...process.env, BLOSSOM_PUBLIC_BASE_URL: `https://localhost:${PORTS.proxy}` };
  spawnTracked("blossom", "node", [resolve(HERE, "local-infra/blossom.mjs"), String(PORTS.blossom)], { env: blossomEnv });
}

function startProxy() {
  spawnTracked("https-proxy", "node", [resolve(HERE, "local-infra/https-proxy.mjs")], {
    env: { ...process.env, PROXY_TARGET_PORT: String(PORTS.blossom), PROXY_LISTEN_PORT: String(PORTS.proxy), TLS_DIR },
  });
}

function startWssRelayProxy() {
  spawnTracked("wss-relay-proxy", "node", [resolve(HERE, "local-infra/wss-relay-proxy.mjs")], {
    env: { ...process.env, PROXY_LISTEN_PORT: String(PORTS.wssRelay), BACKEND_PORT: String(PORTS.relay), TLS_DIR },
  });
}

function startCoordinator() {
  const db = join(RUN_DIR, "coordinator.sqlite");
  log(`coordinator double: db + log in ${RUN_DIR}`);
  // Both coordinator tiers use the chat double: it wires the REAL Marmot admin bot
  // AND implements every matching schema (ai_profile/pair/batch), so it's a superset
  // of the matching-only double. tests/chat runs on chat AND full, and needs MLS on
  // both — the matching-only mock-coordinator.mjs would leave every chat scenario
  // hung on "Setting up your secure chat…". (mock-coordinator.mjs is kept for manual
  // matching-only screenshot runs.)
  const script = "local-infra/mock-coordinator-chat.mjs";
  const env = {
    ...process.env,
    NOSTRAUTICA_COORDINATOR_DB: db,
    // The coordinator reads relays from the event config (wss proxy on these tiers),
    // so it must connect there too — and accept the proxy's self-signed cert. Its
    // MOCK_RELAY default also points at the same wss origin.
    MOCK_RELAY: RELAY_URL_FOR_APP,
    MOCK_COORD_SK: COORD_SK_HEX,
    NODE_TLS_REJECT_UNAUTHORIZED: "0",
    // Specs read this to assert on the daemon's decisions (hierarchy.spec.ts).
    E2E_COORDINATOR_LOG: COORD_LOG,
    ...(tier === "landing" ? { MOCK_LANDING_FIXTURE: "1" } : {}),
  };
  spawnTracked("coordinator", "node", [resolve(HERE, script)], { env });
}

/**
 * Screenshot mode. Playwright's `webServer` normally owns `vite preview`, but the
 * capture script is a plain node program, so this mode starts the preview itself
 * (same command, same PUBLIC_CSP_EXTRA_CONNECT — gotcha #1) and tracks it so
 * teardown still reaches it.
 *
 * Locales run SEQUENTIALLY on purpose. Each one drives several personas through
 * the same relay and coordinator double, and two in flight would interleave
 * their publishes and put one locale's fixture text in another's screenshots.
 *
 * COORDINATOR_NPUB is passed explicitly: screenshot-refresh.mjs defaults to the
 * npub of a hand-run mock, which is NOT the identity this orchestrator gives the
 * double. Leaving it to the default is how a run completes with every
 * coordinator-dependent stem silently skipped.
 *
 * INCLUDE_FLAKY defaults to 1 here, against the capture script's own default.
 * That flag gates eighteen stems behind "the coordinator double sometimes goes
 * inert", and the guides reference most of them (the transcript, the matches
 * list, DMs, mutes, talks, the report). Capturing without it produces a run that
 * exits 0 and leaves the guides pointing at images that were never taken. Set
 * INCLUDE_FLAKY=0 explicitly for a fast pass over the reliable stems only.
 */
async function runShots(env) {
  log("infrastructure healthy — starting preview for the screenshot run");
  await ensureComponent(
    "preview",
    () => httpOk(`http://127.0.0.1:${PORTS.preview}/`),
    () =>
      spawnTracked(
        "preview",
        "sh",
        [
          "-c",
          `PUBLIC_CSP_EXTRA_CONNECT=" ws: wss: http: https:" pnpm --filter @nostrautica/app preview --host 127.0.0.1 --port ${PORTS.preview} --strictPort`,
        ],
        { cwd: REPO_ROOT, env: process.env },
      ),
  );
  // 120s to match playwright.config.ts's webServer budget: a cold `vite preview`
  // on a loaded machine has been seen past the 30s default.
  await pollUntil("preview", () => httpOk(`http://127.0.0.1:${PORTS.preview}/`), {
    timeoutMs: 120_000,
  });
  if (anyChildDied() || tearingDown) return;

  const failures = [];
  for (const locale of SHOT_LOCALES) {
    log(`capturing screenshots: locale ${locale}`);
    const code = await new Promise((done) => {
      // infra:false — this process is SUPPOSED to exit; tracking it only so a
      // SIGINT to the orchestrator tears down the browser it drives.
      const child = spawnTracked("screenshots", "node", [resolve(HERE, SHOT_SCRIPT)], {
        env: {
          ...env,
          LOCALE: locale,
          COORDINATOR_NPUB: COORD_NPUB,
          NOSTRAUTICA_URL: `http://127.0.0.1:${PORTS.preview}`,
          NODE_TLS_REJECT_UNAUTHORIZED: "0",
          INCLUDE_FLAKY: process.env.INCLUDE_FLAKY ?? "1",
        },
        infra: false,
      });
      child.on("exit", (c) => done(c ?? 1));
      child.on("error", () => done(1));
    });
    if (code !== 0) {
      failures.push(locale);
      log(`locale ${locale} FAILED (exit ${code})`);
    }
  }
  if (failures.length) {
    return fail(`screenshot capture failed for: ${failures.join(", ")}`);
  }
  log(`screenshot capture OK for: ${SHOT_LOCALES.join(", ")}`);
  teardown(0);
}

// ── run ─────────────────────────────────────────────────────────────────────
async function main() {
  log(`tier: ${tier}`);
  build();

  // Start each component only if it isn't already up (reuse-if-healthy → never a
  // double-bind). Blossom's proxy needs its cert regardless.
  // Preview is owned by Playwright's `webServer` (playwright.config.ts) — a single
  // owner, so it's never double-bound: the orchestrator builds the app, and the
  // Playwright run below starts `vite preview` with PUBLIC_CSP_EXTRA_CONNECT set
  // at run time (gotcha #1). The orchestrator owns only the non-preview infra.
  if (NEEDS.relay) await ensureComponent("relay", () => wsOpen(`ws://127.0.0.1:${PORTS.relay}`), startRelay);
  if (WSS_RELAY) {
    ensureTlsCert();
    await ensureComponent("wss-relay-proxy", () => wsOpen(`wss://127.0.0.1:${PORTS.wssRelay}`), startWssRelayProxy);
  }
  if (NEEDS.blossom) {
    ensureTlsCert();
    await ensureComponent("blossom", () => tcpOpen(PORTS.blossom), startBlossom);
    await ensureComponent("https-proxy", () => httpOk(`https://127.0.0.1:${PORTS.proxy}/`, { https: true }), startProxy);
  }

  // Health-probe each piece; a probe failure OR a child that died at startup is a
  // LOUD setup failure — never a silent skip (audit D-11).
  if (anyChildDied()) return;
  if (NEEDS.relay) await pollUntil("relay", () => wsOpen(`ws://127.0.0.1:${PORTS.relay}`));
  if (WSS_RELAY) await pollUntil("wss relay proxy", () => wsOpen(`wss://127.0.0.1:${PORTS.wssRelay}`));
  if (NEEDS.blossom) {
    await pollUntil("blossom", () => tcpOpen(PORTS.blossom));
    await pollUntil("blossom https proxy", () => httpOk(`https://127.0.0.1:${PORTS.proxy}/`, { https: true }));
  }
  if (anyChildDied() || tearingDown) return; // a probe or a child already failed

  // The coordinator double has no health port; start it after the relay is up and
  // confirm it stays alive briefly (an immediate exit = setup failure).
  if (NEEDS.coordinator) {
    startCoordinator();
    await sleep(2500);
    const coord = children.find((c) => c.name === "coordinator")?.child;
    if (!coord || coord.exitCode !== null) return fail("coordinator double exited during startup");
    log("coordinator double is up");
  }

  const env = {
    ...process.env,
    // Specs gate on this; the orchestrator only reaches here with the relay UP, so
    // setting it means the integration specs RUN (they never silently skip a tier).
    NOSTRAUTICA_E2E_RELAY: `ws://127.0.0.1:${PORTS.relay}`,
    NOSTRAUTICA_URL: `http://127.0.0.1:${PORTS.preview}`,
    BLOSSOM_PUBLIC_BASE_URL: `https://localhost:${PORTS.proxy}`,
    // The chat specs (tests/chat) attach THIS coordinator by npub; unset on tiers
    // without a coordinator, so those specs self-skip loudly-safely.
    ...(NEEDS.coordinator
      ? { NOSTRAUTICA_E2E_COORDINATOR_NPUB: COORD_NPUB, NOSTRAUTICA_E2E_COORDINATOR_LOG: COORD_LOG }
      : {}),
  };

  if (SHOTS) return runShots(env);

  log(`infrastructure healthy — running Playwright (${SPEC_DIRS.join(", ")})`);
  // Tracked so a SIGINT to the orchestrator also tears down the Playwright group.
  const pw = spawnTracked("playwright", "pnpm", ["exec", "playwright", "test", ...SPEC_DIRS, ...projectArgs, ...playwrightArgs], {
    cwd: HERE,
    env,
    stdio: "inherit",
    infra: false,
  });
  pw.on("exit", (code) => {
    log(`Playwright exited with code ${code ?? 1}`);
    teardown(code ?? 1);
  });
  pw.on("error", (e) => fail(`could not launch Playwright: ${e.message}`));
}

main().catch((e) => fail(e instanceof Error ? e.message : String(e)));
