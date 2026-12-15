import type { Rumor } from "applesauce-common/helpers/gift-wrap";
import type { NostrEvent } from "applesauce-core/helpers/event";
import type { MarmotDatabase } from "../../client/storage/database/types.js";
import { type StoredKeyPackage } from "../../client/storage/key-package-store.js";
/**
 * Read access to one v0.9 store. A v0.9 `GenericKeyValueStore`, a
 * `localforage` instance, or a few lines over a `key`/`value` table all fit.
 */
export interface LegacyKeyValueReader<T> {
    getItem(key: string): Promise<T | null | undefined>;
    keys(): Promise<string[]>;
}
/** A v0.9 `inviteStore` entry. */
export type LegacyInviteEntry = {
    type: "seen";
    ids: string[];
} | {
    type: "received";
    giftwrap: NostrEvent;
} | {
    type: "unread";
    rumor: Rumor;
};
/** A v0.9 `keyPackageStore` entry; the same shape v0.10 keeps in memory. */
export type LegacyKeyPackage = StoredKeyPackage;
/** Yields one group's stored messages (the v0.9 `historyFactory` backend). */
export type LegacyMessageSource = (groupId: string) => AsyncIterable<Rumor> | Iterable<Rumor> | Promise<AsyncIterable<Rumor> | Iterable<Rumor>>;
/**
 * The stores a v0.9 `MarmotClient` was constructed with. Pass every store
 * the client had; omit the ones it did not.
 */
export interface V09Stores {
    groupStateStore: LegacyKeyValueReader<Uint8Array>;
    keyPackageStore?: LegacyKeyValueReader<LegacyKeyPackage>;
    inviteStore?: LegacyKeyValueReader<LegacyInviteEntry>;
    /** Defaults to `groupStateStore`, as in v0.9. */
    lifecycleStore?: LegacyKeyValueReader<Uint8Array>;
    ingestStateStore?: LegacyKeyValueReader<Uint8Array>;
    rewindStore?: LegacyKeyValueReader<Uint8Array>;
    removedMarkerStore?: LegacyKeyValueReader<boolean>;
    /** Each group's message history; see {@link legacyKeyValueMessages}. */
    messages?: LegacyMessageSource;
}
/** Options for {@link migrateV09Database}. */
export interface V09MigrationOptions {
    /**
     * Replace groups, key packages and invites the target already holds.
     * By default they are skipped, so re-running a migration is safe.
     * Replacing a group requires {@link GroupTransaction.clear}.
     */
    overwrite?: boolean;
    /** Convert and validate everything, but write nothing. */
    dryRun?: boolean;
    /**
     * Extra relay URLs for recovering backfill cursors. v0.9 stored cursors
     * under a hash of the relay URL; the group's own relays are always tried.
     */
    knownRelays?: string[];
    /** Called before each group and before the account records. */
    onProgress?: (progress: V09MigrationProgress) => void;
}
/** Progress of a running {@link migrateV09Database}. */
export type V09MigrationProgress = {
    kind: "group";
    groupId: string;
    index: number;
    total: number;
} | {
    kind: "account";
};
/**
 * What happened to one group:
 * - `migrated`: everything that had a v0.10 home was copied.
 * - `stateOnly`: the group works, but its fork history was invalid and was
 *   dropped (see `warnings`); it restarts from the current state, so forks
 *   from before the migration cannot be recovered.
 * - `skipped`: the target already holds the group (see `warnings` when an
 *   overwrite was refused).
 * - `failed`: the group's state could not be read or written; nothing was
 *   written.
 */
export type V09GroupStatus = "migrated" | "stateOnly" | "skipped" | "failed";
/** The outcome for one group. */
export interface V09GroupReport {
    groupId: string;
    status: V09GroupStatus;
    /** Records that could not be migrated, and why. */
    warnings: string[];
    counts: {
        historyNodes: number;
        messages: number;
        deliveries: number;
        wrappers: number;
        effects: number;
        backfill: number;
    };
}
/** The result of {@link migrateV09Database}. */
export interface V09MigrationReport {
    dryRun: boolean;
    groups: V09GroupReport[];
    keyPackages: {
        migrated: number;
        skipped: number;
    };
    invites: {
        migrated: number;
        skipped: number;
    };
    /** Account-level records that could not be migrated. */
    warnings: string[];
}
/**
 * Reads messages a v0.9 `KeyValueRumorHistoryBackend` stored in one shared
 * store under a per-group key prefix (by default `"<groupId>:"`, the
 * layout of a `PrefixedKeyValueStore` per group).
 */
export declare function legacyKeyValueMessages(store: LegacyKeyValueReader<Rumor>, prefix?: (groupId: string) => string): LegacyMessageSource;
/**
 * Revives the tagged JSON some v0.9 adapters wrote, such as the opentui
 * example's SQLite store: `{ "__u8a__": base64 }` becomes a `Uint8Array`
 * and `{ "__bigint__": "123" }` a `bigint`.
 */
export declare function legacyJsonReviver(_key: string, value: unknown): unknown;
/** Wraps a store of tagged JSON text (see {@link legacyJsonReviver}). */
export declare function legacyJsonStore<T>(store: LegacyKeyValueReader<string>): LegacyKeyValueReader<T>;
/**
 * Copies a v0.9 account into a v0.10 {@link MarmotDatabase}: every group
 * (MLS state, fork history, disband and removal records, pending
 * publication, replay and convergence ledgers, backfill cursors, delivery
 * evidence and messages), key packages and invites.
 *
 * Groups already present in the target (including ones only registered, such
 * as a group left in v0.10) are skipped unless `options.overwrite` is set, so
 * an interrupted migration can be re-run. Each group's data commits on its
 * own. An overwrite requires transactional `GroupTransaction.clear` support,
 * preserves the previous data on failure, and never replaces a group whose
 * MLS state in the target differs from the source or that the target marks
 * as left, removed or disbanded.
 *
 * Run it once, before any `MarmotClient` opens the target database. A later
 * run cannot tell a group, key package or invite the client deleted from one
 * that was never migrated, and copies it again.
 */
export declare function migrateV09Database(source: V09Stores, target: MarmotDatabase, options?: V09MigrationOptions): Promise<V09MigrationReport>;
