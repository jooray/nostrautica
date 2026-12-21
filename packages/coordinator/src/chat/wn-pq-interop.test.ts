/**
 * Live interop with a post-quantum-capable White Noise (MDK/MarmotKit 0.24+, whose
 * devices publish a 0x0020 KeyPackage beside the classical 0x0001 one), driven
 * against the vendored classical-only marmot-ts over a real relay. OPT-IN — it
 * needs the MDK `wn`/`wnd` binaries and a throwaway relay:
 *
 *   nak serve --port 17777 &
 *   NOSTRAUTICA_WN_BIN=/path/to/mdk/target/release \
 *   NOSTRAUTICA_WN_RELAY=ws://127.0.0.1:17777 \
 *   pnpm --filter @nostrautica/coordinator exec vitest run src/chat/wn-pq-interop.test.ts
 *
 * It answers three questions:
 *  (a) the White Noise account has a 0x0020 and a 0x0001 KeyPackage on the relay:
 *      which one does the coordinator's discovery return, how does it judge each,
 *      and does adding the classical one work?
 *  (b) the White Noise member sends a self-update commit with its post-quantum era
 *      leaf (0x8013 / 0xf2e3): do marmot-ts members accept it, and do messages
 *      still flow both ways afterwards?
 *  (c) White Noise founds a group with a classical-only marmot-ts invitee: which
 *      ciphersuite does it use, and does marmot-ts accept its Welcome?
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, chmodSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { generateSecretKey, getPublicKey, finalizeEvent } from "nostr-tools/pure";
import { SimplePool } from "nostr-tools/pool";
import { MarmotClient, createChatRumor, createApplicationMessageIntent } from "@internet-privacy/marmot-ts/client";
import { getKeyPackage, selectCurrentKeyPackages, getEpoch } from "@internet-privacy/marmot-ts/core";
import { getAppDataDictionary } from "@internet-privacy/marmot-ts/mls";
import type { NostrNetworkInterface, PublishResponse, Subscribable } from "@internet-privacy/marmot-ts/client";
import { Store } from "../store/db.js";
import { makeMarmotDatabase } from "./stores.js";
import { makeCoordinatorSigner } from "./signer.js";
import { createMarmotClientMls, keyPackageProfile } from "./mls.js";
import { discoverKeyPackages } from "./key-package-discovery.js";

const WN_BIN = process.env.NOSTRAUTICA_WN_BIN;
const RELAY = process.env.NOSTRAUTICA_WN_RELAY ?? "ws://127.0.0.1:17777";
const enabled = !!WN_BIN;

type Ev = { id: string; pubkey: string; kind: number; created_at: number; tags: string[][]; content: string; sig?: string };

const hex = (n: number) => `0x${n.toString(16).padStart(4, "0")}`;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function until<T>(what: string, fn: () => T | Promise<T>, ms = 90_000): Promise<NonNullable<T>> {
  const t0 = Date.now();
  let last: unknown;
  while (Date.now() - t0 < ms) {
    try {
      const v = await fn();
      if (v) return v as NonNullable<T>;
    } catch (e) {
      last = e;
    }
    await sleep(1500);
  }
  throw new Error(`timed out waiting for ${what}${last ? `: ${(last as Error).message}` : ""}`);
}

/** marmot-ts network interface over one real relay. */
function relayNetwork(pool: SimplePool): NostrNetworkInterface {
  const arr = <T>(x: T | T[]) => (Array.isArray(x) ? x : [x]);
  return {
    async publish(_relays, event): Promise<Record<string, PublishResponse>> {
      try {
        await Promise.all(pool.publish([RELAY], event as never));
        return Object.fromEntries([RELAY, ..._relays].map((r) => [r, { from: r, ok: true }]));
      } catch (e) {
        return Object.fromEntries([RELAY, ..._relays].map((r) => [r, { from: r, ok: false, message: String(e) }]));
      }
    },
    async request(_relays, filters) {
      const out: Ev[] = [];
      const seen = new Set<string>();
      for (const f of arr(filters)) {
        for (const e of await pool.querySync([RELAY], f as never, { maxWait: 4000 })) {
          if (!seen.has(e.id)) {
            seen.add(e.id);
            out.push(e as Ev);
          }
        }
      }
      return out as never;
    },
    subscription(_relays, filters): Subscribable<never> {
      return {
        subscribe(observer) {
          const subs = arr(filters).map((f) =>
            pool.subscribe([RELAY], f as never, { onevent: (e) => observer.next?.(e as never) }),
          );
          return { unsubscribe: () => subs.forEach((s) => s.close()) };
        },
      };
    },
    async getUserInboxRelays() {
      return [RELAY];
    },
  };
}

/** A plain marmot-ts member (the PWA's library, coordinator-style encrypted store). */
function memberClient(sk: Uint8Array, network: NostrNetworkInterface): MarmotClient {
  return new MarmotClient({
    signer: makeCoordinatorSigner(sk) as never,
    network,
    database: makeMarmotDatabase(new Store(":memory:", sk)),
    clientId: Buffer.from(generateSecretKey()).toString("hex"),
  });
}

/** kind 10002 / 10050 / 10051 pointing at the test relay, so MDK can reach a marmot-ts user. */
async function publishRelayLists(pool: SimplePool, sk: Uint8Array) {
  const now = Math.floor(Date.now() / 1000);
  for (const [kind, tag] of [
    [10002, "r"],
    [10050, "relay"],
    [10051, "relay"],
  ] as const) {
    await Promise.all(pool.publish([RELAY], finalizeEvent({ kind, created_at: now, tags: [[tag, RELAY]], content: "" }, sk)));
  }
}

/** Accept every pending Welcome addressed to `client` and return the joined group ids. */
async function joinPending(pool: SimplePool, client: MarmotClient, pubkey: string): Promise<string[]> {
  const wraps = await pool.querySync([RELAY], { kinds: [1059], "#p": [pubkey] }, { maxWait: 4000 });
  await client.invites.ingestEvents(wraps as never);
  await client.invites.decryptGiftWraps().catch(() => []);
  const joined: string[] = [];
  for (const invite of await client.invites.getUnread()) {
    const { group } = await client.joinGroupFromWelcome({ welcomeRumor: invite as never });
    await client.invites.markAsRead((invite as { id: string }).id).catch(() => {});
    joined.push(group.idStr);
  }
  return joined;
}

async function sendText(client: MarmotClient, groupId: string, pubkey: string, text: string) {
  await client.groups.send(groupId, createApplicationMessageIntent(createChatRumor({ pubkey, content: text })) as never);
}

async function timelineText(client: MarmotClient, groupId: string): Promise<string> {
  const group = await client.groups.get(groupId);
  const rumors = await (group as unknown as { store: { getTimeline(f: unknown): Promise<{ content: string }[]> } }).store.getTimeline({ kinds: [9] });
  return rumors.map((r) => r.content).join("\n");
}

/**
 * Every leaf as a marmot-ts member sees the tree: its app components (Marmot
 * component ids such as 0x8013 live inside the app_data_dictionary extension),
 * its MLS extension capabilities and ciphersuites, and a fingerprint of its HPKE
 * key so a leaf refresh is visible.
 */
function leafSummary(state: unknown) {
  type Leaf = {
    nodeType: number;
    leaf?: { hpkePublicKey: Uint8Array; extensions: { extensionType: number }[]; capabilities: { extensions: number[]; ciphersuites: number[] } };
  };
  const tree = (state as { ratchetTree: (Leaf | undefined)[] }).ratchetTree;
  return tree
    .filter((n): n is Leaf => !!n && n.nodeType === 1 && !!n.leaf)
    .map((n) => {
      let components: string[] = [];
      try {
        components = (getAppDataDictionary(n.leaf!.extensions as never) ?? []).map((e: { componentId: number }) => hex(e.componentId));
      } catch (e) {
        components = [`undecodable: ${(e as Error).message}`];
      }
      return {
        key: Buffer.from(n.leaf!.hpkePublicKey).toString("hex").slice(0, 8),
        components,
        capExtensions: n.leaf!.capabilities.extensions.map(hex),
        ciphersuites: n.leaf!.capabilities.ciphersuites.filter((c) => c === 1 || c === 0x20).map(hex),
      };
    });
}

describe.skipIf(!enabled)("MDK 0.24 (post-quantum on) ↔ marmot-ts v0.10.0 interop", () => {
  const home = mkdtempSync(join(tmpdir(), "wn-pq-home-"));
  const sockDir = `/private/tmp/wnpq-${process.pid}`;
  const wnEnv = { ...process.env, WN_HOME: home, WN_SECRET_STORE: "file", WN_ALLOW_LOOPBACK_RELAYS: "1", WN_SOCKET: `${sockDir}/d.sock` };
  const wn = (account: string | undefined, args: string[], input?: string) => {
    const out = execFileSync(`${WN_BIN}/wn`, ["--json", ...(account ? ["--account", account] : []), ...args], { input, encoding: "utf8", env: wnEnv });
    const parsed = JSON.parse(out);
    if (!parsed.ok) throw new Error(`wn ${args.join(" ")}: ${JSON.stringify(parsed.error)}`);
    return parsed.result;
  };
  const wnMessages = (account: string, group: string) => JSON.stringify(wn(account, ["messages", "list", group]));
  async function wnAccept(account: string): Promise<string> {
    const id = await until(`wn invite for ${account.slice(0, 8)}`, () => (wn(account, ["groups", "invites"]).invites ?? [])[0]?.group_id as string | undefined);
    wn(account, ["groups", "accept", id]);
    return id;
  }

  const pool = new SimplePool();
  const network = relayNetwork(pool);
  let W = ""; // the MDK 0.24 White Noise account

  beforeAll(async () => {
    mkdirSync(sockDir, { recursive: true });
    chmodSync(sockDir, 0o700);
    execFileSync(`${WN_BIN}/wn`, ["daemon", "start", "--discovery-relays", RELAY, "--default-account-relays", RELAY], { env: wnEnv, stdio: "inherit" });
    W = wn(undefined, ["create-identity"]).account_id;
  }, 120_000);

  afterAll(() => {
    try {
      execFileSync(`${WN_BIN}/wn`, ["daemon", "stop"], { env: wnEnv });
    } catch {
      /* already down */
    }
    pool.destroy();
    rmSync(home, { recursive: true, force: true });
    rmSync(sockDir, { recursive: true, force: true });
  });

  it("(a) PQ + classical KeyPackages: discovery, eligibility, and the classical add; (b) the post-join self-update; (c1) MDK accepts a classical marmot-ts Welcome", async () => {
    // Both KeyPackages of the White Noise account are on the relay.
    const kps = await until("two 30443s from White Noise", async () => {
      const evs = (await pool.querySync([RELAY], { kinds: [30443], authors: [W] }, { maxWait: 4000 })) as Ev[];
      return evs.length >= 2 ? evs : undefined;
    });
    const described = kps.map((e) => {
      const kp = getKeyPackage(e as never) as { cipherSuite: number };
      return { id: e.id.slice(0, 8), d: e.tags.find((t) => t[0] === "d")?.[1]?.slice(0, 8), cs: hex(kp.cipherSuite), profile: keyPackageProfile(e as never) };
    });
    console.log("[a] White Noise 30443s:", JSON.stringify(described));
    expect(new Set(described.map((d) => d.cs))).toEqual(new Set(["0x0001", "0x0020"]));

    // marmot-ts's own slot selection, and the coordinator's discovery.
    const selected = selectCurrentKeyPackages(kps as never) as Ev[];
    console.log("[a] marmot-ts selectCurrentKeyPackages order:", selected.map((e) => hex((getKeyPackage(e as never) as { cipherSuite: number }).cipherSuite)).join(","));
    const discovered = (await discoverKeyPackages({ fetch: (f, r) => network.request(r ?? [RELAY], f as never) as never }, [W], [RELAY], [])) as Ev[];
    console.log("[a] coordinator discoverKeyPackages returns", discovered.length, "events:", discovered.map((e) => hex((getKeyPackage(e as never) as { cipherSuite: number }).cipherSuite)).join(","));

    // The coordinator founds a classical room with one PWA member.
    const coordSk = generateSecretKey();
    const { mls, client: coord } = createMarmotClientMls({ store: new Store(":memory:", coordSk), coordSk, network });
    const pSk = generateSecretKey();
    const P = getPublicKey(pSk);
    const pwa = memberClient(pSk, network);
    await publishRelayLists(pool, pSk);
    await pwa.keyPackages.ensurePublished({ relays: [RELAY] });
    const ids = await mls.createGroup({ name: "PQ interop", description: "", relays: [RELAY] });
    const G = ids.mlsGroupIdHex;
    const [pKp] = (await pool.querySync([RELAY], { kinds: [30443], authors: [P] }, { maxWait: 4000 })) as Ev[];
    await mls.invite(G, pKp as never);
    expect(await joinPending(pool, pwa, P)).toContain(G);

    // How the coordinator judges each of White Noise's KeyPackages for this room.
    const verdicts = [];
    for (const e of discovered) {
      const cs = hex((getKeyPackage(e as never) as { cipherSuite: number }).cipherSuite);
      verdicts.push({ cs, ...(await mls.evaluateKeyPackage(G, e as never)) });
    }
    console.log("[a] coordinator evaluateKeyPackage:", JSON.stringify(verdicts));

    // Feeding the PQ one to the library's invite anyway (throwaway room).
    const pqEvent = discovered.find((e) => (getKeyPackage(e as never) as { cipherSuite: number }).cipherSuite === 0x0020);
    if (pqEvent) {
      const scratch = await mls.createGroup({ name: "PQ scratch", description: "", relays: [RELAY] });
      const err = await coord.groups.invite(scratch.mlsGroupIdHex, pqEvent as never).then(
        () => "no error",
        (e: unknown) => (e instanceof Error ? e.message : String(e)),
      );
      console.log("[a] marmot-ts groups.invite(PQ KeyPackage) →", err);
    }

    // Add the classical one, as syncMember would once it skips the other.
    const classical = discovered.find((e) => (getKeyPackage(e as never) as { cipherSuite: number }).cipherSuite === 0x0001)!;
    expect((await mls.evaluateKeyPackage(G, classical as never)).eligible).toBe(true);
    await mls.invite(G, classical as never);
    expect(await mls.isMember(G, W)).toBe(true);
    const epochAfterAdd = Number(getEpoch((await coord.groups.get(G)).state as never));
    const afterAdd = leafSummary((await coord.groups.get(G)).state);
    const wnLeafKeyAtAdd = afterAdd[afterAdd.length - 1]!.key;
    console.log("[b] leaves right after the add (White Noise's leaf from its KeyPackage):", JSON.stringify(afterAdd));

    // (c1) MDK 0.24 accepts marmot-ts's classical Welcome.
    const wnGroup = await wnAccept(W);
    console.log("[c1] wn accepted the classical Welcome; wn groups show:", JSON.stringify(wn(W, ["groups", "show", wnGroup]).group?.ciphersuite ?? wn(W, ["groups", "show", wnGroup]).group).slice(0, 300));

    // Live ingestion for both marmot-ts members.
    await coord.groups.connect(G);
    await pwa.groups.connect(G);
    await sleep(3000);

    // (b) Ask White Noise for a leaf-refresh self-update (it may already have sent
    // its post-join one) and wait for the marmot-ts members to apply it.
    try {
      wn(W, ["groups", "schedule-self-update", wnGroup]);
    } catch (e) {
      console.log("[b] schedule-self-update:", (e as Error).message);
    }
    // Wait until White Noise's leaf is replaced (its HPKE key changes) on the PWA.
    const leaves = await until("PWA applies White Noise's leaf refresh", async () => {
      const ls = leafSummary((await pwa.groups.get(G)).state);
      return ls.some((l) => l.key === wnLeafKeyAtAdd) ? undefined : ls;
    }, 150_000);
    await sleep(3000);
    const pwaEpoch = Number(getEpoch((await pwa.groups.get(G)).state as never));
    const coordEpoch = Number(getEpoch((await coord.groups.get(G)).state as never));
    console.log(`[b] epochs: after add ${epochAfterAdd}, PWA now ${pwaEpoch}, coordinator now ${coordEpoch}`);
    console.log("[b] leaves as the PWA sees them after the refresh:", JSON.stringify(leaves));
    expect(leaves.some((l) => l.components.includes("0x8013"))).toBe(true);
    expect(coordEpoch).toBe(pwaEpoch);

    // Messages both ways after the self-update.
    await sendText(pwa, G, P, "pwa to wn after self-update");
    await until("wn reads the PWA message", () => wnMessages(W, wnGroup).includes("pwa to wn after self-update"));
    wn(W, ["messages", "send", wnGroup, "wn to pwa after self-update"]);
    await until("PWA reads the wn message", async () => (await timelineText(pwa, G)).includes("wn to pwa after self-update"));
    await until("coordinator reads the wn message", async () => (await timelineText(coord, G)).includes("wn to pwa after self-update"));
    console.log("[b] messages flowed both ways after the self-update");
    pwa.groups.disconnect(G);
    coord.groups.disconnect(G);
  }, 400_000);

  it("(c2) White Noise founds a group with a classical-only marmot-ts invitee", async () => {
    const qSk = generateSecretKey();
    const Q = getPublicKey(qSk);
    const member = memberClient(qSk, network);
    await publishRelayLists(pool, qSk);
    await member.keyPackages.ensurePublished({ relays: [RELAY] });
    await sleep(1500);

    const created = wn(W, ["groups", "create", "mdk-founded", Q]);
    const wnGroup = created.group_id as string;
    const show = wn(W, ["groups", "show", wnGroup]);
    console.log("[c2] wn groups create →", JSON.stringify(show).slice(0, 400));

    const joined = await until("marmot-ts joins from the MDK Welcome", async () => {
      const ids = await joinPending(pool, member, Q);
      return ids.length ? ids : undefined;
    }, 90_000);
    const G = joined[0]!;
    const state = (await member.groups.get(G)).state as { groupContext: { cipherSuite: number } };
    console.log(`[c2] marmot-ts joined ${G.slice(0, 8)}, ciphersuite ${hex(state.groupContext.cipherSuite)}`);
    expect(state.groupContext.cipherSuite).toBe(0x0001);

    await member.groups.connect(G);
    await sleep(3000);
    wn(W, ["messages", "send", wnGroup, "wn founder to marmot-ts"]);
    await until("marmot-ts reads the founder's message", async () => (await timelineText(member, G)).includes("wn founder to marmot-ts"));
    await sendText(member, G, Q, "marmot-ts to wn founder");
    await until("wn reads the marmot-ts message", () => wnMessages(W, wnGroup).includes("marmot-ts to wn founder"));
    console.log("[c2] messages flowed both ways in the MDK-founded group");
    member.groups.disconnect(G);
  }, 300_000);
});
