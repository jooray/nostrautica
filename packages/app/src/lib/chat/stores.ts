/**
 * Marmot MLS state persistence (MARMOT-GROUP-CHAT §5).
 *
 * marmot-ts v0.10 persists all client state (groups, key packages, invites,
 * history, fork tree, replay protection) through a typed {@link MarmotDatabase}.
 * In production we use marmot-ts's built-in `indexedDBDatabase` (prefixed per
 * chat identity); in tests we use `memoryDatabase()`.
 *
 * We also keep the legacy `MarmotKvBackend` (`nostrautica-marmot` IndexedDB)
 * for two things:
 *  - app-owned metadata (`event-groups` coordinate → nostr_group_id bindings,
 *    `profile-published` fingerprints);
 *  - one-time `migrateV09Database()` migration of existing v0.9 browser state
 *    into the v0.10 `MarmotDatabase` on first open.
 */
import {
  memoryDatabase,
  type MarmotDatabase,
  type StoredKeyPackage,
} from "@internet-privacy/marmot-ts/client";
import type { SerializedClientState } from "@internet-privacy/marmot-ts/core";
import { indexedDBDatabase } from "@internet-privacy/marmot-ts/databases/indexeddb";
import {
  migrateV09Database,
  type LegacyInviteEntry,
} from "@internet-privacy/marmot-ts/databases/migrate-v0.9";

/** Legacy v0.9 key-value store shape (used for app metadata and v0.9 migration). */
export interface LegacyKeyValueStore<T> {
  getItem(key: string): Promise<T | null>;
  setItem(key: string, value: T): Promise<T>;
  removeItem(key: string): Promise<void>;
  clear(): Promise<void>;
  keys(): Promise<string[]>;
}

/** Unit-separator between identity, namespace, and the user key (never in a hex/base64 key). */
const SEP = "\x1f";

/** The full-key prefix `namespacedStore` uses for everything under one chat identity. */
export function identityPrefix(identity: string): string {
  return `${identity}${SEP}`;
}

/** The logical namespaces stored in `nostrautica-marmot` KV, namespaced per identity. */
export const MARMOT_NAMESPACES = {
  // Legacy v0.9 marmot-ts stores (migrated once to v0.10 MarmotDatabase).
  groupState: "group-state",
  keyPackage: "key-package",
  invites: "invites",
  rewind: "rewind",
  lifecycle: "lifecycle",
  ingestState: "ingest-state",
  removedMarker: "removed-marker",
  history: "history",
  // Event-coordinate → nostr_group_id binding (APPK-3 event scoping), one per event.
  eventGroups: "event-groups",
  // One-time v0.9 → v0.10 migration marker.
  v10Meta: "v10-meta",
} as const;

/**
 * Minimal key/value backend the namespaced stores drive. Full (already-prefixed)
 * string keys; opaque structured-clone-able values. Deliberately tiny so an
 * in-memory test double and the IndexedDB implementation are trivially exchangeable.
 */
export interface MarmotKvBackend {
  get(fullKey: string): Promise<unknown>;
  set(fullKey: string, value: unknown): Promise<void>;
  del(fullKey: string): Promise<void>;
  /** All stored full keys that begin with `prefix`. */
  keysWithPrefix(prefix: string): Promise<string[]>;
  /** Delete every stored key that begins with `prefix`. */
  clearPrefix(prefix: string): Promise<void>;
}

/**
 * Wrap a backend as a key-value store scoped to `<identity>␟<namespace>␟`.
 * Keys the caller sees are un-prefixed; the prefix is applied/stripped here.
 */
export function namespacedStore<T>(
  backend: MarmotKvBackend,
  identity: string,
  namespace: string,
): LegacyKeyValueStore<T> {
  const prefix = `${identity}${SEP}${namespace}${SEP}`;
  return {
    async getItem(key: string): Promise<T | null> {
      const value = await backend.get(prefix + key);
      // marmot's contract is `T | null`; a missing item is null, never undefined.
      return value === undefined || value === null ? null : (value as T);
    },
    async setItem(key: string, value: T): Promise<T> {
      await backend.set(prefix + key, value);
      return value;
    },
    async removeItem(key: string): Promise<void> {
      await backend.del(prefix + key);
    },
    async clear(): Promise<void> {
      await backend.clearPrefix(prefix);
    },
    async keys(): Promise<string[]> {
      const full = await backend.keysWithPrefix(prefix);
      return full.map((k) => k.slice(prefix.length));
    },
  };
}

/** The legacy v0.9 stores + app-owned `eventGroupStore` for one chat identity. */
export interface MarmotStores {
  groupStateStore: LegacyKeyValueStore<SerializedClientState>;
  keyPackageStore: LegacyKeyValueStore<StoredKeyPackage>;
  inviteStore: LegacyKeyValueStore<LegacyInviteEntry>;
  rewindStore: LegacyKeyValueStore<Uint8Array>;
  lifecycleStore: LegacyKeyValueStore<Uint8Array>;
  ingestStateStore: LegacyKeyValueStore<Uint8Array>;
  removedMarkerStore: LegacyKeyValueStore<boolean>;
  /**
   * Event-coordinate → nostr_group_id (hex) bindings recorded at join time
   * (audit APPK-3). MLS group state is namespaced per IDENTITY, not per event,
   * so without this mapping two chat-enabled events would share one pool of
   * joined groups — and `loadAll()[0]` could route a message to the wrong
   * event's room. Written only for coordinator-verified joins (audit APPK-2).
   */
  eventGroupStore: LegacyKeyValueStore<string>;
}

/** Build the legacy v0.9 + app metadata stores for one chat identity over a backend. */
export function makeMarmotStores(backend: MarmotKvBackend, identity: string): MarmotStores {
  return {
    groupStateStore: namespacedStore(backend, identity, MARMOT_NAMESPACES.groupState),
    keyPackageStore: namespacedStore(backend, identity, MARMOT_NAMESPACES.keyPackage),
    inviteStore: namespacedStore(backend, identity, MARMOT_NAMESPACES.invites),
    rewindStore: namespacedStore(backend, identity, MARMOT_NAMESPACES.rewind),
    lifecycleStore: namespacedStore(backend, identity, MARMOT_NAMESPACES.lifecycle),
    ingestStateStore: namespacedStore(backend, identity, MARMOT_NAMESPACES.ingestState),
    removedMarkerStore: namespacedStore(backend, identity, MARMOT_NAMESPACES.removedMarker),
    eventGroupStore: namespacedStore(backend, identity, MARMOT_NAMESPACES.eventGroups),
  };
}

/** Per-backend in-memory MarmotDatabase cache so test runs sharing an InMemoryKvBackend share DB state. */
const memoryDatabasesByBackend = new WeakMap<MarmotKvBackend, Map<string, MarmotDatabase>>();

/**
 * Open the v0.10 {@link MarmotDatabase} for one chat identity. Production uses
 * `indexedDBDatabase`; tests (non-IndexedDB backends) use a per-identity
 * `memoryDatabase()`. Also returns a one-time `migrateFromV09()` helper that
 * copies any legacy v0.9 IndexedDB state before the client opens groups.
 */
export function openMarmotDatabase(
  backend: MarmotKvBackend,
  identity: string,
): { database: MarmotDatabase; migrateFromV09: () => Promise<void> } {
  let database: MarmotDatabase;
  if (backend instanceof IndexedDbKvBackend && typeof indexedDB !== "undefined") {
    database = indexedDBDatabase({ prefix: `nostrautica-marmot:${identity}` });
  } else {
    let byId = memoryDatabasesByBackend.get(backend);
    if (!byId) {
      byId = new Map();
      memoryDatabasesByBackend.set(backend, byId);
    }
    database = byId.get(identity) ?? memoryDatabase();
    byId.set(identity, database);
  }

  const migrateFromV09 = async (): Promise<void> => {
    const meta = namespacedStore<string>(backend, identity, MARMOT_NAMESPACES.v10Meta);
    if ((await meta.getItem("v09-migrated")) === "1") return;
    const legacy = makeMarmotStores(backend, identity);
    const hasLegacy =
      (await legacy.groupStateStore.keys()).length > 0 ||
      (await legacy.keyPackageStore.keys()).length > 0 ||
      (await legacy.inviteStore.keys()).length > 0;
    if (!hasLegacy) {
      await meta.setItem("v09-migrated", "1");
      return;
    }
    const report = await migrateV09Database(
      {
        groupStateStore: legacy.groupStateStore,
        keyPackageStore: legacy.keyPackageStore,
        inviteStore: legacy.inviteStore,
        rewindStore: legacy.rewindStore,
        lifecycleStore: legacy.lifecycleStore,
        ingestStateStore: legacy.ingestStateStore,
        removedMarkerStore: legacy.removedMarkerStore,
        messages: async function* (groupId: string) {
          const hist = namespacedStore<Parameters<typeof Object.assign>[0]>(
            backend,
            identity,
            `${MARMOT_NAMESPACES.history}:${groupId.toLowerCase()}`,
          );
          for (const key of await hist.keys()) {
            const rumor = await hist.getItem(key);
            if (rumor) yield rumor as never;
          }
        },
      },
      database,
    );
    const failed = report.groups.filter((g) => g.status === "failed");
    if (failed.length === 0) {
      await meta.setItem("v09-migrated", "1");
    }
  };

  return { database, migrateFromV09 };
}

/**
 * Delete every stored key of one MLS group for one chat identity — v0.10 group
 * database (when passed) plus any legacy v0.9 KV keys — without loading it.
 */
export async function purgeGroupLocalState(
  backend: MarmotKvBackend,
  identity: string,
  mlsGroupIdHex: string,
  database?: MarmotDatabase,
): Promise<void> {
  const id = mlsGroupIdHex.toLowerCase();
  if (database) {
    await database.groups.drop(id).catch(() => undefined);
    await database.account
      .transaction((tx) => tx.groups.delete(id))
      .catch(() => undefined);
  }
  for (const ns of [
    MARMOT_NAMESPACES.groupState,
    MARMOT_NAMESPACES.rewind,
    MARMOT_NAMESPACES.lifecycle,
    MARMOT_NAMESPACES.ingestState,
    MARMOT_NAMESPACES.removedMarker,
  ]) {
    const prefix = `${identity}${SEP}${ns}${SEP}`;
    for (const full of await backend.keysWithPrefix(prefix + id)) await backend.del(full);
  }
  await backend.clearPrefix(`${identity}${SEP}${MARMOT_NAMESPACES.history}:${id}${SEP}`);
}

// ── In-memory backend (tests + the marmot in-memory parity path) ──────────────
/** A `Map`-backed {@link MarmotKvBackend}. Deep-clones on write so callers can't
 *  mutate stored state by reference (matching IndexedDB structured-clone semantics). */
export class InMemoryKvBackend implements MarmotKvBackend {
  private readonly map = new Map<string, unknown>();

  async get(fullKey: string): Promise<unknown> {
    return this.map.has(fullKey) ? clone(this.map.get(fullKey)) : undefined;
  }
  async set(fullKey: string, value: unknown): Promise<void> {
    this.map.set(fullKey, clone(value));
  }
  async del(fullKey: string): Promise<void> {
    this.map.delete(fullKey);
  }
  async keysWithPrefix(prefix: string): Promise<string[]> {
    return [...this.map.keys()].filter((k) => k.startsWith(prefix));
  }
  async clearPrefix(prefix: string): Promise<void> {
    for (const k of [...this.map.keys()]) if (k.startsWith(prefix)) this.map.delete(k);
  }
}

/** structuredClone where available (browser + Node ≥17), else a JSON/byte fallback. */
function clone<T>(v: T): T {
  if (typeof structuredClone === "function") return structuredClone(v);
  if (v instanceof Uint8Array) return new Uint8Array(v) as unknown as T;
  return JSON.parse(JSON.stringify(v)) as T;
}

// ── IndexedDB backend (production) ────────────────────────────────────────────
const DB_NAME = "nostrautica-marmot";
const STORE = "kv";

let connection: Promise<IDBDatabase> | undefined;

function openDb(): Promise<IDBDatabase> {
  return (connection ??= new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE);
    };
    req.onblocked = () => {
      connection = undefined;
      reject(new Error("marmot IndexedDB upgrade blocked by another tab"));
    };
    req.onsuccess = () => {
      const db = req.result;
      db.onversionchange = () => {
        connection = undefined;
        db.close();
      };
      db.onclose = () => {
        connection = undefined;
      };
      resolve(db);
    };
    req.onerror = () => {
      connection = undefined;
      reject(req.error);
    };
  }));
}

/** IndexedDB {@link MarmotKvBackend}: one keyed object store; prefix scans use a
 *  bounded key range (`[prefix, prefix+)`) rather than a full-store scan. */
export class IndexedDbKvBackend implements MarmotKvBackend {
  private async tx<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
    const db = await openDb();
    return new Promise<T>((resolve, reject) => {
      const transaction = db.transaction(STORE, mode);
      let result: T;
      let failed: unknown;
      const req = fn(transaction.objectStore(STORE));
      req.onsuccess = () => {
        result = req.result;
      };
      req.onerror = () => {
        failed ??= req.error ?? new Error("marmot IndexedDB request failed");
      };
      transaction.oncomplete = () =>
        failed ? reject(failed) : resolve(result as T);
      transaction.onabort = () =>
        reject(failed ?? transaction.error ?? new Error("marmot IndexedDB transaction aborted"));
      transaction.onerror = () => {
        failed ??= transaction.error ?? new Error("marmot IndexedDB transaction failed");
      };
    });
  }

  async get(fullKey: string): Promise<unknown> {
    const v = await this.tx("readonly", (s) => s.get(fullKey));
    return v === undefined ? undefined : v;
  }
  async set(fullKey: string, value: unknown): Promise<void> {
    await this.tx("readwrite", (s) => s.put(value, fullKey));
  }
  async del(fullKey: string): Promise<void> {
    await this.tx("readwrite", (s) => s.delete(fullKey));
  }
  async keysWithPrefix(prefix: string): Promise<string[]> {
    const range = IDBKeyRange.bound(prefix, prefix + "\uffff", false, true);
    const keys = await this.tx<IDBValidKey[]>("readonly", (s) => s.getAllKeys(range));
    return keys.map((k) => String(k));
  }
  async clearPrefix(prefix: string): Promise<void> {
    const range = IDBKeyRange.bound(prefix, prefix + "\uffff", false, true);
    await this.tx("readwrite", (s) => s.delete(range));
  }
}

/**
 * Drop the cached IndexedDB connection (tests only).
 */
export function __resetMarmotIdbConnectionForTests(): void {
  connection = undefined;
}

/** The shared production backend (one IndexedDB DB for all chat identities). */
let sharedBackend: MarmotKvBackend | undefined;
export function marmotKvBackend(): MarmotKvBackend {
  return (sharedBackend ??= new IndexedDbKvBackend());
}

/** Swap the shared backend (tests only, no IndexedDB in the test env). Pass
 *  `null` to restore the production IndexedDB backend. */
export function __setMarmotKvBackendForTests(b: MarmotKvBackend | null): void {
  sharedBackend = b ?? undefined;
}

/** Convenience: the legacy + metadata stores for a chat identity, IndexedDB-backed. */
export function openMarmotStores(identity: string): MarmotStores {
  return makeMarmotStores(marmotKvBackend(), identity);
}
