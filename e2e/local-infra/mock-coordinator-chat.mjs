/**
 * Mock coordinator with the REAL Marmot admin bot wired in (unlike
 * mock-coordinator.mjs, which omits chatMls entirely). Used for the live Marmot
 * group-chat verification pass (feature-verification 2026-07-16, deliverable A):
 * two app-side browser contexts publish 30443 key packages + 21607 attestations,
 * this process creates the MLS group, adds them, and 445 messages should round-trip.
 *
 * Usage: NOSTRAUTICA_COORDINATOR_DB=/tmp/coord-chat.sqlite \
 *        node e2e/local-infra/mock-coordinator-chat.mjs
 * Prints its npub on startup — attach that in Admin (same as mock-coordinator.mjs).
 */
import { generateSecretKey, getPublicKey } from "nostr-tools/pure";
import { npubEncode } from "nostr-tools/nip19";
import { appendFileSync, writeFileSync } from "node:fs";
import { format } from "node:util";

// Optional: tee the coordinator's console output to a file so a spec can assert on
// what the daemon DECIDED (e.g. "AUTO-APPROVED" on a member_of join), not just on
// what the UI later shows. Set by the orchestrator (E2E_COORDINATOR_LOG); unset for
// manual runs, which keep plain stdout.
const LOG_FILE = process.env.E2E_COORDINATOR_LOG;
if (LOG_FILE) {
  writeFileSync(LOG_FILE, "");
  for (const level of ["log", "warn", "error"]) {
    const orig = console[level].bind(console);
    console[level] = (...args) => {
      orig(...args);
      try {
        appendFileSync(LOG_FILE, format(...args) + "\n");
      } catch {
        /* a full disk must not take the double down */
      }
    };
  }
}

const DIST = new URL("../../packages/coordinator/dist/", import.meta.url);
const { Store } = await import(new URL("store/db.js", DIST));
const { NostrClient } = await import(new URL("nostr/client.js", DIST));
const { Coordinator } = await import(new URL("coordinator.js", DIST));
const { MockStt, MockLlm } = await import(new URL("providers/mock.js", DIST));
const { makeChatNetwork } = await import(new URL("chat/network.js", DIST));
const { createMarmotClientMls } = await import(new URL("chat/mls.js", DIST));
const { retireStaleGroups } = await import(new URL("chat/retire.js", DIST));
const { setRelayConnectPolicy } = await import(new URL("net/relay-guard.js", DIST));
const { buildCoordinatorAnnounce } = await import(new URL("nostr/publisher.js", DIST));

// C4 (audit): the coordinator refuses ws:// and loopback/private relay hosts unless
// the operator opts in — the connect-time SSRF guard (relay-guard) refuses the
// socket, and sanitizeRelayUrls drops the URL from config-derived relay lists (which
// would also starve chat key-package discovery + welcome delivery, silently making
// every attendee hang on "Setting up your secure chat…"). The local e2e stack IS a
// ws://localhost relay, so flip BOTH knobs for this dev double: setRelayConnectPolicy
// for the guard, and relayPolicy on the Coordinator for the sanitizer. Equivalent to
// `security.allow_insecure_urls = true` in a real coordinator.toml.
setRelayConnectPolicy({ allowInsecure: true });
const RELAY_POLICY = { allowInsecure: true };

const RELAY = process.env.MOCK_RELAY ?? "ws://localhost:7777";
const DB = process.env.NOSTRAUTICA_COORDINATOR_DB ?? "/tmp/mock-coord-chat.sqlite";

const skHex = process.env.MOCK_COORD_SK;
const coordSk = skHex ? Buffer.from(skHex, "hex") : generateSecretKey();
const coordPk = getPublicKey(coordSk);
console.log("[mock-coordinator-chat] npub", npubEncode(coordPk));
console.log("[mock-coordinator-chat] hex-sk", Buffer.from(coordSk).toString("hex"));

function handler({ schemaName, user }) {
  if (schemaName === "ai_profile") {
    // Output must vary with input (attendee identity / submitted content) —
    // profile_hash is computed from THIS output and gates match_recompute
    // dedup; a constant canned reply would make every attendee's post-intro
    // reprocess collide with their pre-intro placeholder run and never re-run.
    const u = (user || "").toLowerCase();
    const tag = u.includes("design")
      ? "design"
      : u.includes("rust") || u.includes("embedded")
        ? "engineering"
        : u.includes("privacy")
          ? "privacy"
          : "general";
    return {
      summary: `An event attendee interested in privacy technology (${tag}).`,
      skills: [tag],
      interests: ["privacy"],
      offers: ["enthusiasm"],
      seeks: ["interesting people"],
    };
  }
  if (schemaName === "nostr_summary") {
    return { summary: "Posts regularly about privacy technology." };
  }
  if (schemaName === "profile_translation") {
    return { source_lang: "en", needs_translation: false };
  }
  if (schemaName === "pair_score") {
    return {
      score: 0.72,
      similarity: 0.5,
      complementarity: 0.6,
      reasoning_for_a: "Worth meeting — your interests overlap.",
      reasoning_for_b: "Worth meeting — your interests overlap.",
    };
  }
  if (schemaName === "batch_score" || schemaName === "reverse_batch_score") {
    // Count "--- CANDIDATE n ---" / "--- TARGET n ---" markers to know how many
    // entries the batch expects, and answer every one of them.
    const n = (user.match(/^--- (CANDIDATE|TARGET) \d+ ---$/gm) ?? []).length;
    const matches = [];
    for (let i = 1; i <= n; i++) {
      matches.push({
        index: i,
        score: 0.7,
        similarity: 0.5,
        complementarity: 0.55,
        reasoning_for_target: "You should meet them — your interests and goals line up well for this event.",
      });
    }
    return { matches };
  }
  return {};
}

const stt = new MockStt({ default: "Hi, I'm here to meet people." });
// The landing capture shows reasons a person could have written (landing-fixture.mjs).
const landing = process.env.MOCK_LANDING_FIXTURE === "1" ? (await import("./landing-fixture.mjs")).landingHandler : undefined;
const llm = new MockLlm((req) => landing?.(req) ?? handler(req));

const store = new Store(DB, coordSk);
const client = new NostrClient([RELAY]);

const chatNetwork = makeChatNetwork({ transport: client, defaultRelays: [RELAY] });
const { mls: chatMls } = createMarmotClientMls({ store, coordSk, network: chatNetwork });
// Same startup order as main.ts: retire groups this library generation cannot run
// (pre-0x8009) before anything loads them.
await retireStaleGroups({ store, mls: chatMls, log: (m) => console.log(m) }).catch((e) =>
  console.warn("[chat] retiring stale groups failed:", e),
);
await chatMls.loadAll().catch((e) => console.warn("[chat] loadAll failed:", e));

// Interop testing only: extra relays baked into every new group's routing state,
// e.g. MOCK_EXTRA_GROUP_RELAYS=ws://127.0.0.1:7777 so a White Noise CLI (which
// cannot trust the stack's self-signed wss proxy) reaches the group's 445 traffic
// on the plain nak relay behind it. Unset (the default) changes nothing.
const EXTRA_GROUP_RELAYS = (process.env.MOCK_EXTRA_GROUP_RELAYS ?? "").split(",").map((s) => s.trim()).filter(Boolean);
if (EXTRA_GROUP_RELAYS.length > 0) {
  const create = chatMls.createGroup.bind(chatMls);
  chatMls.createGroup = (opts) => create({ ...opts, relays: [...new Set([...opts.relays, ...EXTRA_GROUP_RELAYS])] });
  console.log("[mock-coordinator-chat] extra group relays", EXTRA_GROUP_RELAYS.join(" "));
}

const coordinator = new Coordinator({
  store,
  transport: client,
  coordSk,
  llm,
  stt,
  sttModel: "mock",
  summaryModel: { provider: "mock", model: "mock-cheap" },
  matchModel: { provider: "mock", model: "mock-strong" },
  embedModel: { provider: "mock", model: "mock-embed" },
  translateModel: { provider: "mock", model: "mock-translate" },
  defaultRelays: [RELAY],
  relayPolicy: RELAY_POLICY,
  transcribe: async () => "Hi, I'm here to meet people building privacy technology.",
  topK: 20,
  chatMls,
});

await coordinator.start();

// Publish the kind-31611 discovery announcement (docs/COORDINATOR-DISCOVERY-PLAN.md).
// See mock-coordinator.mjs for the full story: only the real CLI (main.ts) ever did
// this, so CoordinatorPicker.svelte's discovery subscription found nothing against
// either double and every wait for `.coord-card` timed out. `chat` reflects the
// chatMls wiring above and matches what a real 0.18+ coordinator with Marmot
// enabled discloses: "attest-intent" too, so the chat tier exercises the
// enrol/rejoin intent path that production clients take, not only the legacy
// bare add (MOCK_LEGACY_ATTEST=1 drops it to test against a pre-0.18 coordinator).
try {
  const announce = buildCoordinatorAnnounce(coordSk, {
    v: 2,
    name: landing ? "Harbour Coordinator" : "Mock Coordinator (chat)",
    about: landing
      ? "Runs matching and group chat for small meetups."
      : "Local e2e/screenshot double with Marmot group chat — MockStt/MockLlm, no real API calls.",
    relays: [RELAY],
    features: {
      matching: true,
      talks: false,
      chat: process.env.MOCK_LEGACY_ATTEST === "1" ? ["marmot"] : ["marmot", "attest-intent"],
    },
    pricing: { model: "free" },
  });
  await client.publish(announce, [RELAY]);
  console.log("[mock-coordinator-chat] published kind-31611 discovery announcement");
} catch (e) {
  console.warn("[mock-coordinator-chat] announce publish failed:", e instanceof Error ? e.message : e);
}

console.log("[mock-coordinator-chat] running — attach the npub above in Admin (chat=marmot events)");

let stopped = false;
const shutdown = () => {
  stopped = true;
  coordinator.stop();
  client.close();
  store.close();
  process.exit(0);
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

while (!stopped) {
  await coordinator.jobs.drain();
  await new Promise((r) => setTimeout(r, 500));
}
