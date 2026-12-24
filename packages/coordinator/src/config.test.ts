/**
 * Provider / public URL validation at config load (audit O4): every operator URL
 * must be https/wss, carry no credentials or fragment, and name a public host —
 * insecure/local endpoints only behind the explicit dev flag.
 */
import { describe, it, expect, afterEach, vi } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { nsecEncode } from "nostr-tools/nip19";
import {
  configSchema,
  loadConfig,
  resolveIdentity,
  roleRequiresPrivate,
  validateConfiguredUrl,
  spendExposure,
  type UnknownConfigKey,
} from "./config.js";

const tmpDirs: string[] = [];
afterEach(() => {
  for (const d of tmpDirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function writeConfig(body: string): string {
  const dir = mkdtempSync(join(tmpdir(), "nostrautica-cfg-"));
  tmpDirs.push(dir);
  const path = join(dir, "coordinator.toml");
  writeFileSync(path, body);
  return path;
}

const BASE = `
[relays]
default = ["wss://relay.example"]

[models]
summary = { provider = "venice", model = "m" }
match = { provider = "venice", model = "m" }
embed = { provider = "venice", model = "m" }
`;

describe("validateConfiguredUrl (audit O4)", () => {
  const ok = { allowInsecure: false, label: "test" };
  it("accepts a clean https URL and rejects http by default", () => {
    expect(validateConfiguredUrl("https://api.example/v1", { ...ok, kind: "http" })).toBe("https://api.example/v1");
    expect(() => validateConfiguredUrl("http://api.example", { ...ok, kind: "http" })).toThrow(/must be https:/);
  });
  it("rejects credentials and fragments", () => {
    expect(() => validateConfiguredUrl("https://u:p@api.example", { ...ok, kind: "http" })).toThrow(/credentials/);
    expect(() => validateConfiguredUrl("https://api.example/#x", { ...ok, kind: "http" })).toThrow(/fragment/);
  });
  it("rejects loopback/private hosts unless the dev flag is set", () => {
    expect(() => validateConfiguredUrl("https://127.0.0.1", { ...ok, kind: "http" })).toThrow(/loopback\/private/);
    expect(() => validateConfiguredUrl("https://localhost:3000", { ...ok, kind: "http" })).toThrow(/loopback\/private/);
    expect(validateConfiguredUrl("http://localhost:3000/", { allowInsecure: true, kind: "http", label: "t" })).toBe(
      "http://localhost:3000/",
    );
  });
  it("requires wss for relays", () => {
    expect(validateConfiguredUrl("wss://relay.example", { ...ok, kind: "ws" })).toBe("wss://relay.example/");
    expect(() => validateConfiguredUrl("ws://relay.example", { ...ok, kind: "ws" })).toThrow(/must be wss:/);
  });
});

describe("loadConfig URL validation (audit O4)", () => {
  it("loads a clean config", () => {
    const cfg = loadConfig(writeConfig(BASE));
    expect(cfg.relays.default).toEqual(["wss://relay.example/"]);
  });
  it("excludes relay.nostr.net unless relays.exclude says otherwise", () => {
    expect(loadConfig(writeConfig(BASE)).relays.exclude).toEqual(["wss://relay.nostr.net/"]);
    const body = BASE.replace(/(\[relays\]\n)/, "$1exclude = []\n");
    expect(body).not.toBe(BASE);
    expect(loadConfig(writeConfig(body)).relays.exclude).toEqual([]);
  });
  it("rejects an http Venice base_url", () => {
    const body = BASE + `\n[providers.venice]\nbase_url = "http://api.venice.ai/api/v1"\n`;
    expect(() => loadConfig(writeConfig(body))).toThrow(/providers.venice.base_url.*must be https:/s);
  });
  it("rejects a ws:// default relay", () => {
    const body = `
[relays]
default = ["ws://relay.example"]
[models]
summary = { provider = "venice", model = "m" }
match = { provider = "venice", model = "m" }
embed = { provider = "venice", model = "m" }
`;
    expect(() => loadConfig(writeConfig(body))).toThrow(/relays.default\[0\].*must be wss:/s);
  });
  it("accepts a local relay + http provider under the dev flag", () => {
    const body = `
[relays]
default = ["ws://127.0.0.1:7777"]
[models]
summary = { provider = "venice", model = "m" }
match = { provider = "venice", model = "m" }
embed = { provider = "venice", model = "m" }
[providers.venice]
base_url = "http://localhost:3000/v1"
[security]
allow_insecure_urls = true
`;
    const cfg = loadConfig(writeConfig(body));
    expect(cfg.providers.venice?.base_url).toBe("http://localhost:3000/v1");
    expect(cfg.relays.default).toEqual(["ws://127.0.0.1:7777/"]);
  });
});


/**
 * A mistyped or renamed config key used to vanish without a trace: the schema
 * objects were non-strict, so zod dropped the key and reported nothing. That is
 * how `pricing.free_organizers` (renamed to `free_eids` in spec §9 D5, and left
 * stale in the example TOML) got uncommented on a live coordinator and produced no
 * allowlist, no error and no log — the event crossed the free tier into `grace`,
 * then `blocked`, and every paid job for it parked mid-event.
 */
describe("omitted sections", () => {
  it("get every inner default, not an empty object", () => {
    // `.default({})` on a section means `{}` to zod 4; config.ts uses `.prefault`.
    // With the former, `max_events` and every budget would load as `undefined`,
    // and a comparison against `undefined` never trips a limit.
    const cfg = configSchema.parse({
      relays: { default: ["wss://relay.example"] },
      models: Object.fromEntries(["summary", "match", "embed"].map((r) => [r, { provider: "venice", model: "m" }])),
    });
    expect(cfg.models.translate).toEqual({ provider: "venice", model: "gemini-3-flash-preview" });
    expect(cfg.stt).toEqual({ provider: "venice-stt", model: "openai/whisper-large-v3" });
    expect(cfg.coordinator).toEqual({ announce: true, name: "Nostrautica coordinator" });
    expect(cfg.pricing).toEqual({ model: "free", free_eids: [] });
    expect(cfg.matching).toEqual({
      prefilter_threshold: 50,
      prefilter_top_m: 30,
      prefilter_random: 10,
      top_k: 20,
      batch_size: 10,
    });
    expect(cfg.security).toEqual({
      max_events: 50,
      allowed_eid_pubkeys: [],
      allow_unverified_model_privacy: false,
      relay_allowlist: [],
      allow_insecure_urls: false,
      allow_unbounded_spend: false,
    });
    expect(Object.keys(cfg.budgets)).toHaveLength(10);
    for (const [limit, value] of Object.entries(cfg.budgets)) expect(value, limit).toBeGreaterThan(0);
  });
});

describe("unknown config keys are loud", () => {
  it("reports a renamed key by its full path and still loads", () => {
    const body = BASE + `\n[pricing]\nmodel = "per_user"\nfree_organizers = ["abc"]\n`;
    const seen: UnknownConfigKey[] = [];
    const cfg = loadConfig(writeConfig(body), { onUnknownKeys: (k) => seen.push(...k) });
    expect(seen.map((u) => u.path)).toEqual(["pricing.free_organizers"]);
    expect(seen[0]!.section).toBe("pricing");
    // Dropped, as before — but now the operator is told, instead of watching an
    // allowlist they believe is in effect do nothing.
    expect(cfg.pricing.free_eids).toEqual([]);
    expect(cfg.pricing.model).toBe("per_user");
  });

  it("reports a top-level table nobody knows", () => {
    const body = BASE + `\n[matchmaking]\ntop_k = 5\n`;
    const seen: UnknownConfigKey[] = [];
    loadConfig(writeConfig(body), { onUnknownKeys: (k) => seen.push(...k) });
    expect(seen.map((u) => u.path)).toEqual(["matchmaking"]);
  });

  it("reports several unknown keys at once, across sections", () => {
    const body =
      BASE + `\n[matching]\ntop_kk = 5\nprefilter_topm = 3\n\n[security]\nmax_event = 1\n`;
    const seen: UnknownConfigKey[] = [];
    const cfg = loadConfig(writeConfig(body), { onUnknownKeys: (k) => seen.push(...k) });
    expect(seen.map((u) => u.path).sort()).toEqual([
      "matching.prefilter_topm",
      "matching.top_kk",
      "security.max_event",
    ]);
    expect(cfg.matching.top_k).toBe(20); // the default, because the typo set nothing
    expect(cfg.security.max_events).toBe(50);
  });

  it("warns on the console when no handler is supplied (the daemon path)", () => {
    const body = BASE + `\n[coordinator]\nnaem = "typo"\n`;
    const warned: string[] = [];
    const spy = vi.spyOn(console, "warn").mockImplementation((m: unknown) => void warned.push(String(m)));
    try {
      loadConfig(writeConfig(body));
    } finally {
      spy.mockRestore();
    }
    expect(warned.join("\n")).toMatch(/UNKNOWN KEY coordinator\.naem/);
  });

  it("a REAL validation error still throws (an unknown key is not a licence to ignore)", () => {
    const body = `
[relays]
default = ["wss://relay.example"]
[models]
summary = { provider = "venice", model = "m" }
match = { provider = "venice", model = "m" }
[matching]
bogus = 1
`;
    // `models.embed` is missing — that is a schema violation, not a stray key.
    expect(() => loadConfig(writeConfig(body))).toThrow();
  });
});

/**
 * Audit DS41-028. The install check compares the allowlist against the canonical
 * lowercase hex of the coordinate's E_id, so an npub (the form the daemon's own
 * startup line prints) or uppercase hex matched nothing and every install was
 * denied, with no error anywhere.
 */
describe("security.allowed_eid_pubkeys is normalized at load", () => {
  const HEX = "3bf0c63fcb93463407af97a5e5ee64fa883d107ef9e558472c4eb9aaaefa459d";
  const NPUB = "npub180cvv07tjdrrgpa0j7j7tmnyl2yr6yr7l8j4s3evf6u64th6gkwsyjh6w6";
  it("accepts npub and uppercase hex, stored as lowercase hex", () => {
    const body = BASE + `\n[security]\nallowed_eid_pubkeys = ["${NPUB}", "${HEX.toUpperCase()}"]\n`;
    expect(loadConfig(writeConfig(body)).security.allowed_eid_pubkeys).toEqual([HEX, HEX]);
  });
  it("refuses an entry that is neither, at load", () => {
    const body = BASE + `\n[security]\nallowed_eid_pubkeys = ["not-a-key"]\n`;
    expect(() => loadConfig(writeConfig(body))).toThrow(/not an npub or 64-char hex/);
  });
});

describe("matching knobs are counts, not arbitrary numbers", () => {
  it("rejects a negative top_k", () => {
    const body = BASE + `\n[matching]\ntop_k = -1\n`;
    expect(() => loadConfig(writeConfig(body))).toThrow();
  });
  it("rejects a fractional prefilter_top_m", () => {
    const body = BASE + `\n[matching]\nprefilter_top_m = 3.5\n`;
    expect(() => loadConfig(writeConfig(body))).toThrow();
  });
  it("still accepts the shipped example values", () => {
    const body =
      BASE +
      `\n[matching]\nprefilter_threshold = 50\nprefilter_top_m = 30\nprefilter_random = 10\ntop_k = 20\nbatch_size = 10\n`;
    const cfg = loadConfig(writeConfig(body));
    expect(cfg.matching).toEqual({
      prefilter_threshold: 50,
      prefilter_top_m: 30,
      prefilter_random: 10,
      top_k: 20,
      batch_size: 10,
    });
  });
});

/**
 * SEC-7. The per-event budgets bound one installation, and install is
 * protocol-level: an announced coordinator that accepts any E_id hands out as
 * many of those budgets as `security.max_events` allows, all drawn on one
 * provider key. This is the startup gate that refuses that shape.
 */
describe("SEC-7 spend exposure at startup", () => {
  it("passes with the shipped defaults, which carry a daemon-wide ceiling", () => {
    const cfg = loadConfig(writeConfig(BASE));
    // Announced and open to any installer — the normal public-coordinator shape —
    // but bounded, so it boots.
    expect(cfg.coordinator.announce).toBe(true);
    expect(cfg.security.allowed_eid_pubkeys).toEqual([]);
    expect(spendExposure(cfg)).toBeUndefined();
  });

  it("flags an announced, open coordinator whose daemon budgets are all zeroed", () => {
    const body =
      BASE +
      `\n[budgets]\ndaemon_bytes_per_window = 0\ndaemon_duration_sec_per_window = 0\ndaemon_calls_per_window = 0\n`;
    const msg = spendExposure(loadConfig(writeConfig(body)));
    expect(msg).toBeDefined();
    // The message has to name the way out, not just the problem — an operator
    // hitting this at 3am needs the knob, not a lecture.
    expect(msg).toMatch(/allowed_eid_pubkeys/);
    expect(msg).toMatch(/announce/);
    // The budget counts job runs, and a run can bill several requests (audit
    // KIMIK31 R-6): calling it "provider calls" understated the exposure.
    expect(msg).not.toMatch(/provider calls/);
    expect(msg).toMatch(/paid job runs/);
    expect(msg).toMatch(/several provider requests/);
  });

  it("clears once ANY of the three conditions no longer holds", () => {
    const zeroed = `\n[budgets]\ndaemon_bytes_per_window = 0\ndaemon_duration_sec_per_window = 0\ndaemon_calls_per_window = 0\n`;
    // Not announced: nobody can discover it to install against it.
    expect(spendExposure(loadConfig(writeConfig(BASE + zeroed + `\n[coordinator]\nannounce = false\n`)))).toBeUndefined();
    // Restricted installs: only known organizers get a budget at all.
    const allowed = `\n[security]\nallowed_eid_pubkeys = ["${"a".repeat(64)}"]\n`;
    expect(spendExposure(loadConfig(writeConfig(BASE + zeroed + allowed)))).toBeUndefined();
    // The call ceiling alone is enough to bound the total.
    const oneLimit = `\n[budgets]\ndaemon_bytes_per_window = 0\ndaemon_duration_sec_per_window = 0\ndaemon_calls_per_window = 1000\n`;
    expect(spendExposure(loadConfig(writeConfig(BASE + oneLimit)))).toBeUndefined();
  });

  it("does not accept a media-only ceiling as a spend bound (audit R-47)", () => {
    // Text joins, match runs and translations decode no media, so bytes and
    // duration ceilings never trip on them: every LLM call is still unbounded.
    const mediaOnly = `\n[budgets]\ndaemon_bytes_per_window = 1000\ndaemon_duration_sec_per_window = 3600\ndaemon_calls_per_window = 0\n`;
    const msg = spendExposure(loadConfig(writeConfig(BASE + mediaOnly)));
    expect(msg).toBeDefined();
    expect(msg).toMatch(/daemon_calls_per_window/);
  });
});

describe("resolveIdentity never echoes a mistyped secret (audit R-61)", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("a bad nsec checksum throws a fixed message without the key", () => {
    const good = nsecEncode(new Uint8Array(32).fill(7));
    const typo = good.slice(0, -1) + (good.endsWith("q") ? "p" : "q");
    vi.stubEnv("NOSTRAUTICA_COORDINATOR_NSEC", typo);
    const cfg = loadConfig(writeConfig(BASE));
    let message = "";
    try {
      resolveIdentity(cfg);
    } catch (e) {
      message = (e as Error).message;
    }
    expect(message).toMatch(/not a valid nsec/);
    // Not the key, and not any long run of it either.
    expect(message).not.toContain(typo.slice(5, 25));
  });
});

// Moved from the deleted providers/privacy.test.ts (audit R-81): the knob is
// config's, and resolveRoleRoutes (routes.test.ts) is the live enforcement.
describe("roleRequiresPrivate (spec §16.2 knob)", () => {
  const models = (match: Record<string, unknown> = {}) => ({
    summary: { provider: "venice", model: "s" },
    match: { provider: "venice", model: "m", ...match },
    embed: { provider: "venice", model: "e" },
  });

  it("uses the per-role override when present, else the provider default", () => {
    const cfg = configSchema.parse({
      relays: { default: ["wss://relay.example"] },
      providers: { venice: { require_private: true } },
      models: models({ require_private: false }),
    });
    expect(roleRequiresPrivate(cfg, "summary")).toBe(true);
    expect(roleRequiresPrivate(cfg, "match")).toBe(false);
  });

  it("a provider default of false is inherited by roles without an override", () => {
    const cfg = configSchema.parse({
      relays: { default: ["wss://r"] },
      providers: { venice: { require_private: false } },
      models: models(),
    });
    expect(roleRequiresPrivate(cfg, "summary")).toBe(false);
  });
});
