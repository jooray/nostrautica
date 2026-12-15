import { EventSigner } from "applesauce-core";
import { EventEmitter } from "eventemitter3";
import { ClientState, CryptoProvider } from "../../vendor/ts-mls/index.js";
import type { ConvergencePolicy } from "../../core/convergence.js";
import { GroupHistoryTree } from "../../engine/history-tree.js";
import type { IngestionPoolOptions } from "../../engine/ingestion-pool.js";
import type { AuditContextOptions, AuditSink } from "../../audit/index.js";
import { RetainedHistoryStore } from "../../engine/retained-store.js";
import type { MediaCacheStore } from "../media/store.js";
import type { MarmotDatabase, MarmotGroupDatabase } from "./database/types.js";
import { MarmotGroup, type GroupDisbandedEvent } from "../group/marmot-group.js";
import type { NostrNetworkInterface } from "../nostr-interface.js";
/** Options accepted by {@link GroupRegistry}. */
export type GroupRegistryOptions = {
    /** The account and per-group databases. */
    database: MarmotDatabase;
    signer: EventSigner;
    network: NostrNetworkInterface;
    /** Optional forensic audit sink inherited by loaded groups. */
    audit?: AuditSink;
    /** Required when `audit` is set; contains stable engine/account/session metadata. */
    auditContext?: AuditContextOptions;
    cryptoProvider?: CryptoProvider;
    /** Convergence policy applied to loaded groups (rollback horizon, selection). */
    convergencePolicy?: ConvergencePolicy;
    /** Ingestion-pool tuning applied to loaded groups (size + epoch-age bounds). */
    ingestionPool?: IngestionPoolOptions;
    /** The client's media cache; a dropped group's cached media is deleted. */
    mediaStore?: MediaCacheStore;
};
/** A new group's opened database and how to finish or undo its creation. */
export type GroupStorageHandle = {
    database: MarmotGroupDatabase;
    dropDatabase: () => Promise<void>;
    /** Clears the creation intent once the first save is durable. */
    complete: () => Promise<void>;
    /** Rolls the creation back (database, row and intent). */
    abort: () => Promise<void>;
};
/** Cache-level events emitted by {@link GroupRegistry}. */
export type GroupRegistryEvents = {
    /** Emitted when the set of loaded (cached) groups changes. */
    updated: (groups: MarmotGroup[]) => void;
    /** Emitted when a group is loaded from the store into the cache. */
    loaded: (group: MarmotGroup) => void;
    /** Emitted when an inbound commit removed the client from a tracked group. */
    removed: (group: MarmotGroup) => void;
    /** Emitted after durable canonical disband notification delivery is recorded. */
    disbanded: (group: MarmotGroup, evidence: GroupDisbandedEvent) => void;
    /** Emitted when {@link GroupRegistry.loadAll} skips a group that failed to load. */
    loadFailed: (groupId: Uint8Array, error: unknown) => void;
};
/**
 * Owns the in-memory cache of {@link MarmotGroup} instances and the
 * store-backed read/hydrate path: caching, per-group destroy listeners,
 * concurrent-load deduplication, and group construction from a
 * {@link ClientState}. The orchestrating {@link GroupsManager} layers the
 * higher-level lifecycle events (created/imported/joined/destroyed/left) on top.
 */
export declare class GroupRegistry extends EventEmitter<GroupRegistryEvents> {
    #private;
    readonly database: MarmotDatabase;
    readonly signer: EventSigner;
    readonly network: NostrNetworkInterface;
    readonly audit?: AuditSink;
    readonly auditContext?: AuditContextOptions;
    readonly cryptoProvider: CryptoProvider;
    readonly convergencePolicy?: ConvergencePolicy;
    readonly ingestionPool?: IngestionPoolOptions;
    readonly mediaStore?: MediaCacheStore;
    constructor(options: GroupRegistryOptions);
    /** Returns the list of currently loaded (cached) group instances. */
    get loaded(): MarmotGroup[];
    /** Releases cached and activating groups; pending loads cannot repopulate them. */
    dispose(): void;
    /** Reads the cached instance for a group id, without loading from the store. */
    peek(groupId: Uint8Array | string): MarmotGroup | undefined;
    /**
     * Permanently deletes a group: its database, then its account row. A
     * `destroy` intent makes the two steps resumable after a crash. Missing
     * groups are not an error.
     */
    drop(groupId: Uint8Array | string): Promise<void>;
    /**
     * Registers a new group and opens its database. The account row and a
     * `create` intent commit together; call `complete()` after the group's first
     * save, or `abort()` if it failed. An interrupted creation is completed or
     * rolled back the next time the registry starts.
     */
    prepare(state: ClientState, kind?: "create" | "join"): Promise<GroupStorageHandle>;
    /** Builds a group instance from a {@link ClientState} (not cached). */
    build(state: ClientState, database: MarmotGroupDatabase, retained?: RetainedHistoryStore, historyTree?: GroupHistoryTree): Promise<MarmotGroup>;
    /**
     * Records that the account left a group whose data was deleted, so later
     * lookups report the departure instead of an unknown group.
     */
    markLeft(groupId: Uint8Array | string): Promise<void>;
    /** Loads a group from the store, hydrated but not cached. */
    load(groupId: Uint8Array | string): Promise<MarmotGroup>;
    /** Caches a group, attaches lifecycle forwarders, then activates its state. */
    track(group: MarmotGroup): Promise<void>;
    /** Removes a group instance from the cache and detaches its listeners. */
    untrack(groupId: Uint8Array | string): void;
    /** Lists the ids of every persisted group (from the account `groups` table). */
    listIds(): Promise<Uint8Array[]>;
    /**
     * Checks if a group exists: it has an account row and its database holds
     * canonical state or a disband tombstone.
     */
    has(groupId: Uint8Array | string): Promise<boolean>;
    /** Gets a group from cache or loads it from the store, caching the result. */
    get(groupId: Uint8Array | string): Promise<MarmotGroup>;
    /**
     * Loads all groups from the store and returns the ones that loaded. A group
     * that fails to load is skipped and reported through `loadFailed`, so one
     * broken group never keeps the others from loading.
     */
    loadAll(): Promise<MarmotGroup[]>;
}
