/**
 * Coordinator-side Marmot MLS state persistence (MARMOT-GROUP-CHAT §4.3).
 *
 * marmot-ts v0.10 persists all client state through a typed {@link MarmotDatabase}
 * (an account database plus one database per group). In the coordinator that state
 * is the group's ONLY admin material and must survive restarts, so it lives in
 * SQLite — and, being MLS private key material + group secrets, it is ENCRYPTED
 * AT REST under the coordinator identity key using the exact `Store.protect`/`reveal`
 * NIP-44 scheme the event-key columns already use (`marmot_kv` table).
 *
 * Storing the typed tables inside `marmot_kv` under `v10:*` namespaces keeps all
 * MLS secrets NIP-44-encrypted at rest without a SQLite schema migration, and
 * {@link makeMarmotDatabase} automatically runs a one-time `migrateV09Database()`
 * pass on first open if legacy v0.9 keys exist in `marmot_kv`.
 */
import {
  selectMessages,
  type AccountReader,
  type AccountTransaction,
  type BackfillRow,
  type DeliveryRow,
  type DisbandCandidateRow,
  type EffectRow,
  type GroupReader,
  type GroupRecord,
  type GroupRecordUpdate,
  type GroupRow,
  type GroupTransaction,
  type HistoryNodeRow,
  type HistoryRow,
  type IntentRow,
  type InviteRow,
  type InviteState,
  type KeyPackageRow,
  type MarmotAccountDatabase,
  type MarmotDatabase,
  type MarmotGroupDatabase,
  type MarmotGroupDatabases,
  type MediaSecretRefRow,
  type MediaSecretRow,
  type MessageRow,
  type PublicationRow,
  type StoredKeyPackage,
  type WrapperRow,
} from "@internet-privacy/marmot-ts/client";
import type { SerializedClientState } from "@internet-privacy/marmot-ts/core";
import {
  migrateV09Database,
  type LegacyInviteEntry,
} from "@internet-privacy/marmot-ts/databases/migrate-v0.9";
import type { Store } from "../store/db.js";
import { bytesToBase64, base64ToBytes } from "@nostrautica/protocol";

/** Legacy v0.9 key-value store shape (used for v0.9 → v0.10 migration and tests). */
export interface LegacyKeyValueStore<T> {
  getItem(key: string): Promise<T | null>;
  setItem(key: string, value: T): Promise<T>;
  removeItem(key: string): Promise<void>;
  clear(): Promise<void>;
  keys(): Promise<string[]>;
}

/** The logical namespaces stored in `marmot_kv`. */
export const MARMOT_NAMESPACES = {
  // Legacy v0.9 marmot-ts stores (read once by migrateV09Database).
  groupState: "group-state",
  keyPackage: "key-package",
  invites: "invites",
  rewind: "rewind",
  lifecycle: "lifecycle",
  ingestState: "ingest-state",
  removedMarker: "removed-marker",
  // Ours, not marmot's: when each member leaf last sent or committed (audit K-1).
  leafActivity: "leaf-activity",
  // Ours: pending-publication records set aside because the group would not load
  // with them (audit K-8). Kept for diagnosis, never read back by marmot.
  pendingPublicationBackup: "pending-publication-bak",
  // Ours: devices the coordinator added recently, per group, so the lost-Add
  // repair survives a restart (audit KIMIK31 C-4). Read by MarmotAdmin.
  recentInvites: "recent-invites",
  // Ours: devices removed on purpose at the MLS layer only — a co-admin's Remove,
  // or a self_remove we auto-committed — so the roster backfill and durable syncs
  // do not invite them straight back. Per group. Read by MarmotAdmin.
  deliberateRemovals: "deliberate-removals",
} as const;

/** The legacy + coordinator-owned namespaces whose keys are per group. */
const PER_GROUP_NAMESPACES = [
  MARMOT_NAMESPACES.groupState,
  MARMOT_NAMESPACES.rewind,
  MARMOT_NAMESPACES.lifecycle,
  MARMOT_NAMESPACES.ingestState,
  MARMOT_NAMESPACES.removedMarker,
  MARMOT_NAMESPACES.leafActivity,
  MARMOT_NAMESPACES.pendingPublicationBackup,
  MARMOT_NAMESPACES.recentInvites,
  MARMOT_NAMESPACES.deliberateRemovals,
];

const V10_META_NS = "v10:meta";
const V10_MIGRATED_KEY = "v09-migrated";

const ACCOUNT_TABLES = ["keyPackages", "invites", "groups", "intents"] as const;
const GROUP_TABLES = [
  "group",
  "publication",
  "history",
  "disbandCandidates",
  "wrappers",
  "effects",
  "backfill",
  "messages",
  "deliveries",
  "messagesExpiry",
  "messageRetention",
  "deliveriesExpiry",
  "mediaSecrets",
  "mediaSecretRefs",
] as const;

type AccountTableName = (typeof ACCOUNT_TABLES)[number];
type GroupTableName = (typeof GROUP_TABLES)[number];

const accountNs = (table: AccountTableName) => `v10:a:${table}`;
const groupNs = (groupId: string, table: GroupTableName) => `v10:g:${groupId.toLowerCase()}:${table}`;

// ── structured-clone-safe string codec ───────────────────────────────────────
// marmot's stored values contain Uint8Array (MLS private keys, group state bytes)
// and may contain bigint (MLS epochs). JSON drops both, so we tag them. Tag
// objects use a reserved `$marmot` discriminator that a plain data object never
// carries, so decode is unambiguous.
type Tagged = { $marmot: "u8"; b64: string } | { $marmot: "bigint"; v: string };

function replacer(_key: string, value: unknown): unknown {
  if (value instanceof Uint8Array) {
    return { $marmot: "u8", b64: bytesToBase64(value) } satisfies Tagged;
  }
  if (typeof value === "bigint") {
    return { $marmot: "bigint", v: value.toString() } satisfies Tagged;
  }
  return value;
}

function reviveTag(value: Tagged): Uint8Array | bigint {
  return value.$marmot === "u8" ? base64ToBytes(value.b64) : BigInt(value.v);
}

/**
 * Serialize a structured-clone value to a string, preserving `Uint8Array`/`bigint`.
 */
export function encodeValue(value: unknown): string {
  return JSON.stringify(value, replacer);
}

/** Inverse of {@link encodeValue}. Walks the tree, reviving tagged nodes. */
export function decodeValue<T>(text: string): T {
  const parsed = JSON.parse(text);
  return walk(parsed) as T;
}

function walk(node: unknown): unknown {
  if (node === null || typeof node !== "object") return node;
  if (Array.isArray(node)) return node.map(walk);
  if ((node as { $marmot?: string }).$marmot) return reviveTag(node as Tagged);
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(node as Record<string, unknown>)) out[k] = walk(v);
  return out;
}

/**
 * A legacy key-value store scoped to one SQLite `marmot_kv` namespace, backed
 * by the encrypting {@link Store}.
 */
export function sqliteStore<T>(store: Store, namespace: string): LegacyKeyValueStore<T> {
  return {
    async getItem(key: string): Promise<T | null> {
      const text = store.marmotKvGet(namespace, key);
      return text === undefined ? null : decodeValue<T>(text);
    },
    async setItem(key: string, value: T): Promise<T> {
      store.marmotKvSet(namespace, key, encodeValue(value));
      return value;
    },
    async removeItem(key: string): Promise<void> {
      store.marmotKvDelete(namespace, key);
    },
    async clear(): Promise<void> {
      store.marmotKvClear(namespace);
    },
    async keys(): Promise<string[]> {
      return store.marmotKvKeys(namespace);
    },
  };
}

/** Legacy v0.9 store bundle (for migration and migration tests). */
export interface MarmotStores {
  groupStateStore: LegacyKeyValueStore<SerializedClientState>;
  keyPackageStore: LegacyKeyValueStore<StoredKeyPackage>;
  inviteStore: LegacyKeyValueStore<LegacyInviteEntry>;
  rewindStore: LegacyKeyValueStore<Uint8Array>;
  lifecycleStore: LegacyKeyValueStore<Uint8Array>;
  ingestStateStore: LegacyKeyValueStore<Uint8Array>;
  removedMarkerStore: LegacyKeyValueStore<boolean>;
}

/** Build the legacy v0.9 encrypted-at-rest stores over the coordinator SQLite store. */
export function makeMarmotStores(store: Store): MarmotStores {
  return {
    groupStateStore: sqliteStore(store, MARMOT_NAMESPACES.groupState),
    keyPackageStore: sqliteStore(store, MARMOT_NAMESPACES.keyPackage),
    inviteStore: sqliteStore(store, MARMOT_NAMESPACES.invites),
    rewindStore: sqliteStore(store, MARMOT_NAMESPACES.rewind),
    lifecycleStore: sqliteStore(store, MARMOT_NAMESPACES.lifecycle),
    ingestStateStore: sqliteStore(store, MARMOT_NAMESPACES.ingestState),
    removedMarkerStore: sqliteStore(store, MARMOT_NAMESPACES.removedMarker),
  };
}

// ── v0.10 MarmotDatabase over encrypted marmot_kv ────────────────────────────

const copy = <T>(value: T): T => structuredClone(value);
const byKey =
  <T>(key: (row: T) => string) =>
  (a: T, b: T) => {
    const ka = key(a);
    const kb = key(b);
    return ka < kb ? -1 : ka > kb ? 1 : 0;
  };
const compareExpiry = (a: string, b: string) => a.length - b.length || (a < b ? -1 : a > b ? 1 : 0);

function historyNodeOf(row: HistoryRow): HistoryNodeRow {
  const node: HistoryNodeRow = { tag: row.tag, epoch: row.epoch };
  if (row.parentTag !== undefined) node.parentTag = row.parentTag;
  if (row.commitDigest !== undefined) node.commitDigest = row.commitDigest;
  if (row.senderLeafIndex !== undefined) node.senderLeafIndex = row.senderLeafIndex;
  return node;
}

function applyGroupUpdate(record: GroupRecord, update: GroupRecordUpdate): GroupRecord {
  const next: Record<string, unknown> = { ...record };
  for (const [key, value] of Object.entries(update)) {
    if (value === undefined) continue;
    if (value === null) delete next[key];
    else next[key] = value;
  }
  return next as GroupRecord;
}

/**
 * Copy-on-write transactional table store backed by `Store.marmotKv*`
 * (NIP-44 encrypted at rest). Loads all rows on construction and flushes only
 * mutated/deleted keys when a transaction commits.
 */
class KvTableStore<TName extends string> {
  committed: Record<TName, Map<string, unknown>>;
  closed = false;
  #queue: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly store: Store,
    private readonly names: readonly TName[],
    private readonly nsFor: (table: TName) => string,
  ) {
    const tables = {} as Record<TName, Map<string, unknown>>;
    for (const name of names) {
      const ns = nsFor(name);
      const map = new Map<string, unknown>();
      for (const key of store.marmotKvKeys(ns)) {
        const raw = store.marmotKvGet(ns, key);
        if (raw !== undefined) map.set(key, decodeValue(raw));
      }
      tables[name] = map;
    }
    this.committed = tables;
  }

  run<R>(
    fn: (
      tables: Record<TName, Map<string, unknown>>,
      write: (table: TName) => Map<string, unknown>,
    ) => Promise<R>,
  ): Promise<R> {
    const task = this.#queue.then(async () => {
      if (this.closed) throw new Error("Database is closed");
      const working = { ...this.committed };
      const copied = new Set<TName>();
      const write = (table: TName) => {
        if (!copied.has(table)) {
          working[table] = new Map(working[table]);
          copied.add(table);
        }
        return working[table];
      };
      const result = await fn(working, write);
      // Persist only tables touched by this transaction.
      for (const table of copied) {
        const ns = this.nsFor(table);
        const prev = this.committed[table];
        const next = working[table];
        for (const key of prev.keys()) {
          if (!next.has(key)) this.store.marmotKvDelete(ns, key);
        }
        for (const [key, val] of next.entries()) {
          if (prev.get(key) !== val) this.store.marmotKvSet(ns, key, encodeValue(val));
        }
      }
      this.committed = working;
      return result;
    });
    this.#queue = task.catch(() => undefined);
    return task;
  }

  clearAll(): void {
    for (const name of this.names) {
      this.store.marmotKvClear(this.nsFor(name));
      this.committed[name] = new Map();
    }
  }
}

const getRow = <T>(tables: Record<string, Map<string, unknown>>, table: string, key: string): T | undefined => {
  const row = tables[table]?.get(key);
  return row === undefined ? undefined : copy(row as T);
};
const allRows = <T>(tables: Record<string, Map<string, unknown>>, table: string): T[] =>
  [...(tables[table]?.values() ?? [])].map((row) => copy(row as T));

function groupReader(tables: () => Record<GroupTableName, Map<string, unknown>>): GroupReader {
  function expiry<T>(table: "messages" | "deliveries") {
    const indexKey = `${table}Expiry` as "messagesExpiry" | "deliveriesExpiry";
    const deadlines = () => tables()[indexKey] as Map<string, string>;
    return {
      due: async (now: string): Promise<T[]> => {
        const result: T[] = [];
        for (const [id, deadline] of deadlines()) {
          if (compareExpiry(deadline, now) <= 0) {
            const row = getRow<T>(tables(), table, id);
            if (row !== undefined) result.push(row);
          }
        }
        return result;
      },
      nextExpiry: async (): Promise<string | undefined> => {
        let first: string | undefined;
        for (const deadline of deadlines().values()) {
          if (first === undefined || compareExpiry(deadline, first) < 0) first = deadline;
        }
        return first;
      },
    };
  }
  const deliveries = () => allRows<DeliveryRow>(tables(), "deliveries");
  const byId = byKey<{ id: string }>((row) => row.id);
  const refs = () => allRows<MediaSecretRefRow>(tables(), "mediaSecretRefs");
  return {
    group: async () => getRow<GroupRecord>(tables(), "group", "group") ?? {},
    publication: async () => getRow<PublicationRow>(tables(), "publication", "publication"),
    history: {
      nodes: async () =>
        allRows<HistoryRow>(tables(), "history")
          .map(historyNodeOf)
          .sort(byKey((row) => row.tag)),
      get: async (tag) => getRow<HistoryRow>(tables(), "history", tag),
      all: async () => allRows<HistoryRow>(tables(), "history").sort(byKey((row) => row.tag)),
    },
    disbandCandidates: {
      all: async () =>
        allRows<DisbandCandidateRow>(tables(), "disbandCandidates").sort(byKey((row) => row.commitDigest)),
    },
    wrappers: {
      getSyncPairs: async (since, until) =>
        allRows<WrapperRow>(tables(), "wrappers").flatMap(({ id, created_at }) =>
          created_at !== undefined && created_at >= since && created_at <= until ? [{ id, created_at }] : [],
        ),
      all: async () => allRows<WrapperRow>(tables(), "wrappers").sort(byKey((row) => row.id)),
      get: async (id) => getRow<WrapperRow>(tables(), "wrappers", id),
    },
    effects: {
      all: async () => allRows<EffectRow>(tables(), "effects").sort(byKey((row) => row.digest)),
      get: async (digest) => getRow<EffectRow>(tables(), "effects", digest),
      byState: async (state) =>
        allRows<EffectRow>(tables(), "effects")
          .filter((row) => row.state === state)
          .sort(byKey((row) => row.digest)),
    },
    backfill: {
      all: async () => allRows<BackfillRow>(tables(), "backfill").sort(byKey((row) => row.relay)),
      get: async (relay) => getRow<BackfillRow>(tables(), "backfill", relay),
    },
    messageRetention: {
      get: async (id) => getRow<string>(tables(), "messageRetention", id),
    },
    messages: {
      ...expiry<MessageRow>("messages"),
      all: async () => allRows<MessageRow>(tables(), "messages").sort(byId),
      get: async (id) => getRow<MessageRow>(tables(), "messages", id),
      query: async (filter) => selectMessages(allRows<MessageRow>(tables(), "messages"), filter),
    },
    deliveries: {
      ...expiry<DeliveryRow>("deliveries"),
      all: async () => deliveries().sort(byId),
      byRumor: async (rumorId) => deliveries().filter((row) => row.rumorId === rumorId).sort(byId),
      countByRumor: async (rumorId) =>
        deliveries().filter((row) => row.rumorId === rumorId && row.witness === undefined).length,
      withWitness: async () => deliveries().filter((row) => row.witness !== undefined).sort(byId),
      withEvidence: async () => deliveries().filter((row) => row.evidence !== undefined).sort(byId),
    },
    mediaSecrets: {
      get: async (componentId, stateTag) =>
        getRow<MediaSecretRow>(tables(), "mediaSecrets", `${componentId}:${stateTag}`),
      list: async () =>
        allRows<MediaSecretRow>(tables(), "mediaSecrets")
          .map(({ secret, ...info }) => {
            secret.fill(0);
            return info;
          })
          .sort(byId),
    },
    mediaSecretRefs: {
      all: async () => refs().sort(byId),
      byRumor: async (rumorId) => refs().filter((row) => row.rumorId === rumorId).sort(byId),
      countByState: async (stateTag) => refs().filter((row) => row.stateTag === stateTag).length,
      byCiphertext: async (hash) => refs().filter((row) => row.ciphertextSha256 === hash).sort(byId),
    },
  };
}

class KvGroupDatabase implements MarmotGroupDatabase {
  group: GroupReader["group"];
  publication: GroupReader["publication"];
  history: GroupReader["history"];
  disbandCandidates: GroupReader["disbandCandidates"];
  wrappers: GroupReader["wrappers"];
  effects: GroupReader["effects"];
  backfill: GroupReader["backfill"];
  messages: GroupReader["messages"];
  messageRetention: GroupReader["messageRetention"];
  deliveries: GroupReader["deliveries"];
  mediaSecrets: GroupReader["mediaSecrets"];
  mediaSecretRefs: GroupReader["mediaSecretRefs"];

  constructor(private readonly kv: KvTableStore<GroupTableName>) {
    const reader = groupReader(() => kv.committed);
    this.group = reader.group;
    this.publication = reader.publication;
    this.history = reader.history;
    this.disbandCandidates = reader.disbandCandidates;
    this.wrappers = reader.wrappers;
    this.effects = reader.effects;
    this.backfill = reader.backfill;
    this.messages = reader.messages;
    this.messageRetention = reader.messageRetention;
    this.deliveries = reader.deliveries;
    this.mediaSecrets = reader.mediaSecrets;
    this.mediaSecretRefs = reader.mediaSecretRefs;
  }

  transaction<T>(fn: (tx: GroupTransaction) => Promise<T>): Promise<T> {
    return this.kv.run((tables, write) => {
      const reader = groupReader(() => tables);
      const put = (table: GroupTableName, key: string, row: unknown) => {
        write(table).set(key, copy(row));
      };
      const remove = (table: GroupTableName, key: string) => {
        write(table).delete(key);
      };
      function expiringWrites<R extends { id: string; expiresAt?: string }>(table: "messages" | "deliveries") {
        const index = `${table}Expiry` as "messagesExpiry" | "deliveriesExpiry";
        return {
          put: async (row: R) => {
            put(table, row.id, row);
            if (row.expiresAt === undefined) remove(index, row.id);
            else put(index, row.id, row.expiresAt);
          },
          delete: async (id: string) => {
            remove(table, id);
            remove(index, id);
          },
        };
      }
      const tx: GroupTransaction = {
        ...reader,
        clear: async () => {
          for (const table of GROUP_TABLES) write(table).clear();
        },
        updateGroup: async (update) => {
          const current = (tables.group.get("group") as GroupRecord | undefined) ?? {};
          const next = applyGroupUpdate(current, update);
          if (Object.keys(next).length) put("group", "group", next);
          else remove("group", "group");
        },
        setPublication: async (row) => {
          if (row) put("publication", "publication", row);
          else remove("publication", "publication");
        },
        history: {
          ...reader.history,
          put: async (row) => put("history", row.tag, row),
          delete: async (tag) => remove("history", tag),
        },
        disbandCandidates: {
          ...reader.disbandCandidates,
          put: async (row) => put("disbandCandidates", row.commitDigest, row),
          clear: async () => write("disbandCandidates").clear(),
        },
        wrappers: {
          ...reader.wrappers,
          put: async (row) => put("wrappers", row.id, row),
          deleteBelow: async (floor, except = []) => {
            const keep = new Set(except);
            const table = write("wrappers");
            for (const [id, row] of table) {
              if ((row as WrapperRow).epoch < floor && !keep.has(id)) table.delete(id);
            }
          },
        },
        effects: {
          ...reader.effects,
          put: async (row) => put("effects", row.digest, row),
          delete: async (digest) => remove("effects", digest),
        },
        backfill: {
          ...reader.backfill,
          put: async (row) => put("backfill", row.relay, row),
          delete: async (relay) => remove("backfill", relay),
        },
        messageRetention: {
          ...reader.messageRetention,
          put: async (id, deadline) => {
            if (!tables.messageRetention.has(id)) put("messageRetention", id, deadline);
          },
          clear: async () => write("messageRetention").clear(),
        },
        messages: {
          ...reader.messages,
          allForCleanup: reader.messages.all!,
          ...expiringWrites<MessageRow>("messages"),
        },
        deliveries: {
          ...reader.deliveries,
          allForCleanup: reader.deliveries.all!,
          ...expiringWrites<DeliveryRow>("deliveries"),
        },
        mediaSecrets: {
          ...reader.mediaSecrets,
          put: async (row) => put("mediaSecrets", row.id, row),
          delete: async (componentId, stateTag) => remove("mediaSecrets", `${componentId}:${stateTag}`),
        },
        mediaSecretRefs: {
          ...reader.mediaSecretRefs,
          put: async (row) => put("mediaSecretRefs", row.id, row),
          delete: async (id) => remove("mediaSecretRefs", id),
          clear: async () => write("mediaSecretRefs").clear(),
        },
      };
      return fn(tx);
    });
  }

  async close(): Promise<void> {}
}

function accountReader(tables: () => Record<AccountTableName, Map<string, unknown>>): AccountReader {
  const byId = byKey<{ id: string }>((row) => row.id);
  const invites = () => allRows<InviteRow>(tables(), "invites");
  return {
    keyPackages: {
      get: async (ref) => getRow<KeyPackageRow>(tables(), "keyPackages", ref),
      all: async () => allRows<KeyPackageRow>(tables(), "keyPackages").sort(byKey((row) => row.ref)),
    },
    invites: {
      all: async () => invites().sort(byId),
      get: async (id) => getRow<InviteRow>(tables(), "invites", id),
      byState: async (state: InviteState) =>
        invites()
          .filter((row) => row.state === state)
          .sort((a, b) => a.receivedAt - b.receivedAt || byId(a, b)),
      byRumor: async (rumorId) => invites().find((row) => row.rumorId === rumorId),
    },
    groups: {
      get: async (id) => getRow<GroupRow>(tables(), "groups", id),
      all: async () => allRows<GroupRow>(tables(), "groups").sort(byId),
    },
    intents: {
      all: async () => allRows<IntentRow>(tables(), "intents").sort(byId),
    },
  };
}

class KvAccountDatabase implements MarmotAccountDatabase {
  keyPackages: AccountReader["keyPackages"];
  invites: AccountReader["invites"];
  groups: AccountReader["groups"];
  intents: AccountReader["intents"];
  private readonly kv: KvTableStore<AccountTableName>;

  constructor(store: Store) {
    this.kv = new KvTableStore(store, ACCOUNT_TABLES, accountNs);
    const reader = accountReader(() => this.kv.committed);
    this.keyPackages = reader.keyPackages;
    this.invites = reader.invites;
    this.groups = reader.groups;
    this.intents = reader.intents;
  }

  transaction<T>(fn: (tx: AccountTransaction) => Promise<T>): Promise<T> {
    return this.kv.run((tables, write) => {
      const reader = accountReader(() => tables);
      const put = (table: AccountTableName, key: string, row: unknown) => {
        write(table).set(key, copy(row));
      };
      const remove = (table: AccountTableName, key: string) => {
        write(table).delete(key);
      };
      const tx: AccountTransaction = {
        keyPackages: {
          ...reader.keyPackages,
          put: async (row) => put("keyPackages", row.ref, row),
          delete: async (ref) => remove("keyPackages", ref),
        },
        invites: {
          ...reader.invites,
          put: async (row) => put("invites", row.id, row),
          delete: async (id) => remove("invites", id),
        },
        groups: {
          ...reader.groups,
          put: async (row) => put("groups", row.id, row),
          delete: async (id) => remove("groups", id),
        },
        intents: {
          ...reader.intents,
          put: async (row) => put("intents", row.id, row),
          delete: async (id) => remove("intents", id),
        },
      };
      return fn(tx);
    });
  }

  async close(): Promise<void> {}
}

/** Active per-Store group caches so out-of-band helpers (quarantine/purge) stay coherent,
 *  while each `makeMarmotDatabase(store)` instance keeps its own cache (so a simulated
 *  restart over the same `Store` reads fresh from SQLite). */
const activeGroupCaches = new WeakMap<Store, Set<Map<string, KvTableStore<GroupTableName>>>>();

function registerGroupCache(store: Store, cache: Map<string, KvTableStore<GroupTableName>>): void {
  let set = activeGroupCaches.get(store);
  if (!set) {
    set = new Set();
    activeGroupCaches.set(store, set);
  }
  set.add(cache);
}

class KvGroupDatabases implements MarmotGroupDatabases {
  private readonly cache = new Map<string, KvTableStore<GroupTableName>>();

  constructor(private readonly store: Store) {
    registerGroupCache(store, this.cache);
  }

  async open(groupId: string): Promise<MarmotGroupDatabase> {
    const id = groupId.toLowerCase();
    let kv = this.cache.get(id);
    if (!kv || kv.closed) {
      kv = new KvTableStore(this.store, GROUP_TABLES, (table) => groupNs(id, table));
      this.cache.set(id, kv);
    }
    return new KvGroupDatabase(kv);
  }

  async drop(groupId: string): Promise<void> {
    const id = groupId.toLowerCase();
    const kv = this.cache.get(id);
    if (kv) {
      kv.closed = true;
      kv.clearAll();
      this.cache.delete(id);
    } else {
      for (const table of GROUP_TABLES) this.store.marmotKvClear(groupNs(id, table));
    }
  }
}

/**
 * Build the encrypted-at-rest v0.10 {@link MarmotDatabase} over the coordinator
 * SQLite store. Runs a one-time `migrateV09Database()` pass lazily on first
 * access when legacy v0.9 keys are present in `marmot_kv`.
 */
export function makeMarmotDatabase(store: Store): MarmotDatabase {
  const raw: MarmotDatabase = {
    account: new KvAccountDatabase(store),
    groups: new KvGroupDatabases(store),
  };

  let migration: Promise<void> | undefined;
  const ensureMigrated = (): Promise<void> => {
    if (migration) return migration;
    migration = (async () => {
      if (store.marmotKvGet(V10_META_NS, V10_MIGRATED_KEY) === "1") return;
      const hasLegacy =
        store.marmotKvKeys(MARMOT_NAMESPACES.groupState).length > 0 ||
        store.marmotKvKeys(MARMOT_NAMESPACES.keyPackage).length > 0 ||
        store.marmotKvKeys(MARMOT_NAMESPACES.invites).length > 0;
      if (!hasLegacy) {
        store.marmotKvSet(V10_META_NS, V10_MIGRATED_KEY, "1");
        return;
      }
      const report = await migrateV09Database(makeMarmotStores(store), raw);
      const failed = report.groups.filter((g) => g.status === "failed");
      const migrated = report.groups.filter((g) => g.status === "migrated" || g.status === "stateOnly");
      console.log(
        `[chat] migrated marmot v0.9 → v0.10: ${migrated.length}/${report.groups.length} group(s), ` +
          `${report.keyPackages.migrated} keyPackage(s), ${report.invites.migrated} invite(s)` +
          (failed.length ? ` (${failed.length} failed)` : ""),
      );
      for (const g of report.groups) {
        if (g.warnings.length || g.status === "failed") {
          console.warn(`[chat] v0.9 migration group ${g.groupId.slice(0, 12)} (${g.status}):`, g.warnings);
        }
      }
      if (failed.length === 0) {
        store.marmotKvSet(V10_META_NS, V10_MIGRATED_KEY, "1");
      }
    })();
    return migration;
  };

  const withMigration = <A extends unknown[], R>(fn: (...args: A) => Promise<R>) =>
    async (...args: A): Promise<R> => {
      await ensureMigrated();
      return fn(...args);
    };

  return {
    account: {
      keyPackages: {
        get: withMigration((ref) => raw.account.keyPackages.get(ref)),
        all: withMigration(() => raw.account.keyPackages.all()),
      },
      invites: {
        ...(raw.account.invites.all
          ? { all: withMigration(() => raw.account.invites.all!()) }
          : {}),
        get: withMigration((id) => raw.account.invites.get(id)),
        byState: withMigration((state) => raw.account.invites.byState(state)),
        byRumor: withMigration((rumorId) => raw.account.invites.byRumor(rumorId)),
      },
      groups: {
        get: withMigration((id) => raw.account.groups.get(id)),
        all: withMigration(() => raw.account.groups.all()),
      },
      intents: {
        all: withMigration(() => raw.account.intents.all()),
      },
      transaction: withMigration((fn) => raw.account.transaction(fn)),
      close: () => raw.account.close(),
    },
    groups: {
      open: withMigration((groupId) => raw.groups.open(groupId)),
      drop: withMigration((groupId) => raw.groups.drop(groupId)),
    },
  };
}

/** A `prepared` ingest wrapper older than this is aged out (audit R-44). */
export const PREPARED_WRAPPER_TTL_MS = 24 * 60 * 60 * 1000;
/** At most this many `prepared` ingest wrappers are kept per group (audit R-44). */
export const MAX_PREPARED_WRAPPERS_PER_GROUP = 1000;

/**
 * Age out legacy v0.9 MLS ingest evidence that will never settle (audit R-44).
 * marmot-ts v0.10 no longer writes `prepared` wrapper rows (only settled
 * accepted/stale/invalidated rows), so this only cleans any leftover legacy
 * v0.9 rows in `ingest-state`.
 */
export function expireStalePreparedWrappers(
  store: Store,
  mlsGroupIdHex: string,
  now: number,
  ttlMs = PREPARED_WRAPPER_TTL_MS,
  cap = MAX_PREPARED_WRAPPERS_PER_GROUP,
): number {
  const ns = MARMOT_NAMESPACES.ingestState;
  const decoder = new TextDecoder();
  let kept = 0;
  let removed = 0;
  for (const { k, created_at } of store.marmotKvKeysWithPrefix(ns, `${mlsGroupIdHex.toLowerCase()}/ingest/wrapper/v1/`)) {
    const text = store.marmotKvGet(ns, k);
    if (text === undefined) continue;
    let prepared = false;
    try {
      const value = JSON.parse(decoder.decode(decodeValue<Uint8Array>(text))) as { state?: unknown };
      prepared = value.state === "prepared";
    } catch {
      continue; // unreadable evidence is the library's to judge, not ours
    }
    if (!prepared) continue;
    if (now - created_at > ttlMs || kept >= cap) {
      store.marmotKvDelete(ns, k);
      removed++;
    } else {
      kept++;
    }
  }
  return removed;
}

/**
 * Delete every persisted key belonging to one MLS group, without loading it.
 */
export function purgeGroupState(store: Store, mlsGroupIdHex: string): void {
  const id = mlsGroupIdHex.toLowerCase();
  for (const cache of activeGroupCaches.get(store) ?? []) {
    const cached = cache.get(id);
    if (cached) {
      cached.closed = true;
      cached.clearAll();
      cache.delete(id);
    }
  }
  for (const table of GROUP_TABLES) store.marmotKvClear(groupNs(id, table));
  store.marmotKvDelete(accountNs("groups"), id);
  for (const ns of PER_GROUP_NAMESPACES) {
    for (const key of store.marmotKvKeys(ns)) {
      if (key.toLowerCase() === id || key.toLowerCase().startsWith(id)) store.marmotKvDelete(ns, key);
    }
  }
}

/**
 * Where MarmotClientMls keeps its per-group leaf-activity map (audit K-1): one
 * JSON string per group, keyed by the MLS group id hex.
 */
export interface LeafActivityStore {
  get(mlsGroupIdHex: string): string | undefined;
  set(mlsGroupIdHex: string, value: string): void;
  delete(mlsGroupIdHex: string): void;
}

export function leafActivityStore(store: Store): LeafActivityStore {
  return {
    get: (id) => store.marmotKvGet(MARMOT_NAMESPACES.leafActivity, id.toLowerCase()),
    set: (id, value) => store.marmotKvSet(MARMOT_NAMESPACES.leafActivity, id.toLowerCase(), value),
    delete: (id) => store.marmotKvDelete(MARMOT_NAMESPACES.leafActivity, id.toLowerCase()),
  };
}

/**
 * Legacy v0.9 key for a group's retained pending publication, in `rewind`.
 */
export function pendingPublicationKvKey(mlsGroupIdHex: string): string {
  return `${mlsGroupIdHex.toLowerCase()}/pending-publication/v1`;
}

/** What a retained pending-publication record says about the commit it holds. */
export interface RetainedCommit {
  /** The signed kind-445's event id. */
  eventId: string;
  /** The relays it was published to. */
  relays: string[];
  /** The kind-445's created_at (seconds), when present. */
  createdAt?: number;
  /** The serialized parent ClientState, when present (for its epoch). */
  parentState?: Uint8Array;
}

/**
 * Read just enough of a group's retained pending-publication record to find its
 * commit on a relay (audit KIMIK31 C-2): the kind-445's id and the relays it went
 * to. Checks v0.10's typed `publication` table first, then falls back to v0.9's
 * `rewind` key. Never throws.
 */
export function retainedCommitOf(store: Store, mlsGroupIdHex: string): RetainedCommit | undefined {
  try {
    const v10 = store.marmotKvGet(groupNs(mlsGroupIdHex, "publication"), "publication");
    if (v10 !== undefined) {
      const row = decodeValue<Partial<PublicationRow>>(v10);
      const eventId = row?.envelope?.id;
      const relays = row?.relays;
      if (
        typeof eventId === "string" &&
        /^[0-9a-f]{64}$/.test(eventId) &&
        Array.isArray(relays) &&
        relays.length > 0 &&
        relays.every((r) => typeof r === "string")
      ) {
        return {
          eventId,
          relays,
          ...(typeof row.envelope?.created_at === "number" ? { createdAt: row.envelope.created_at } : {}),
          ...(row.parentState instanceof Uint8Array ? { parentState: row.parentState } : {}),
        };
      }
    }
    const text = store.marmotKvGet(MARMOT_NAMESPACES.rewind, pendingPublicationKvKey(mlsGroupIdHex));
    if (text === undefined) return undefined;
    const bytes = decodeValue<unknown>(text);
    if (!(bytes instanceof Uint8Array)) return undefined;
    const record = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)) as {
      relays?: unknown;
      work?: { envelope?: { id?: unknown; created_at?: unknown }; pending?: { parentState?: { $bytes?: unknown } } };
    };
    const eventId = record?.work?.envelope?.id;
    const relays = record?.relays;
    if (typeof eventId !== "string" || !/^[0-9a-f]{64}$/.test(eventId)) return undefined;
    if (!Array.isArray(relays) || relays.length === 0 || !relays.every((r) => typeof r === "string")) return undefined;
    const createdAt = record.work?.envelope?.created_at;
    const parentHex = record.work?.pending?.parentState?.$bytes;
    return {
      eventId,
      relays: relays as string[],
      ...(typeof createdAt === "number" ? { createdAt } : {}),
      ...(typeof parentHex === "string" && /^([0-9a-f]{2})*$/.test(parentHex)
        ? { parentState: Uint8Array.from(parentHex.match(/../g) ?? [], (h) => parseInt(h, 16)) }
        : {}),
    };
  } catch {
    return undefined;
  }
}

/**
 * Move one group's pending-publication record out of marmot's way (audit K-8):
 * copy the stored (still encrypted-at-rest) value to the backup namespace under
 * `<key>.bak.<now>`, then delete the original. Returns the backup key, or
 * undefined when there was no record. Touches nothing else of the group.
 */
export function quarantinePendingPublication(store: Store, mlsGroupIdHex: string, now: number): string | undefined {
  const id = mlsGroupIdHex.toLowerCase();
  const v10Ns = groupNs(id, "publication");
  const v10Val = store.marmotKvGet(v10Ns, "publication");
  if (v10Val !== undefined) {
    const backup = `${id}/pending-publication/v10.bak.${now}`;
    store.marmotKvSet(MARMOT_NAMESPACES.pendingPublicationBackup, backup, v10Val);
    store.marmotKvDelete(v10Ns, "publication");
    for (const cache of activeGroupCaches.get(store) ?? []) {
      cache.get(id)?.committed.publication.delete("publication");
    }
    return backup;
  }
  const key = pendingPublicationKvKey(id);
  const value = store.marmotKvGet(MARMOT_NAMESPACES.rewind, key);
  if (value === undefined) return undefined;
  const backup = `${key}.bak.${now}`;
  store.marmotKvSet(MARMOT_NAMESPACES.pendingPublicationBackup, backup, value);
  store.marmotKvDelete(MARMOT_NAMESPACES.rewind, key);
  return backup;
}
