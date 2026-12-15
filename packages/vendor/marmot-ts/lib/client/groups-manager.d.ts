import type { MarmotGroupSnapshot } from "./group/marmot-group.js";
import { EventSigner } from "applesauce-core";
import { type NostrEvent } from "applesauce-core/helpers";
import { EventEmitter } from "eventemitter3";
import type { MediaCacheBackend } from "./media/media-cache.js";
import { MediaCacheStore } from "./media/store.js";
import { CiphersuiteImpl, ClientState, CryptoProvider, Welcome } from "../vendor/ts-mls/index.js";
import type { MarmotGroupInfo } from "../core/client-state.js";
import type { ConvergencePolicy } from "../core/convergence.js";
import type { IngestionPoolOptions } from "../engine/ingestion-pool.js";
import type { AuditContextOptions, AuditSink } from "../audit/index.js";
import type { MarmotDatabase } from "./storage/database/types.js";
import { MarmotGroup, type GroupDisbandedEvent } from "./group/marmot-group.js";
import { type GroupImageProfile, type GroupImageOperationOptions, type GroupImageMutationResult } from "./group/group-image-service.js";
import type { WelcomeKeyPackageCandidate } from "./storage/key-package-store.js";
import { type CreateGroupOptions } from "./group-factory.js";
import type { GroupRuntime } from "./runtime/group-runtime.js";
import type { GroupPublishResult, GroupSessionSendIntent } from "./session/group-effects.js";
import type { DispositionedIngestResult, GroupSession } from "./session/group-session.js";
import type { NostrNetworkInterface, PublishResponse } from "./nostr-interface.js";
import { type RejectReason, type VerifyEventMethod } from "./verify.js";
/** Deterministic bounded LRU used by long-lived group subscriptions. */
export declare class BoundedIdCache {
    #private;
    readonly capacity: number;
    constructor(capacity: number);
    get size(): number;
    has(id: string): boolean;
    delete(id: string): void;
    add(id: string): void;
}
/**
 * Options for {@link GroupsManager.connect} / {@link GroupsManager.connectAll}.
 * They apply while the group stays live; to change them, disconnect the group
 * and connect it again.
 */
export interface ConnectOptions {
    /**
     * Relays to subscribe on when a group carries no relays of its own. A live
     * group with neither its own relays nor a fallback watches nothing until a
     * commit gives it relays (it cannot receive, just as it cannot send).
     */
    fallbackRelays?: string[];
    /**
     * Overlap, in seconds, re-fetched behind each relay's stored backfill
     * cursor (and ahead of the live subscription's start) to absorb relay clock
     * skew and late-propagating events. Defaults to 600 (10 minutes).
     */
    backfillSlackSeconds?: number;
    /** Fallback pagination page size. Ignored by network.backfill. Defaults to 500. */
    backfillPageSize?: number;
    /**
     * Maximum fallback pages per relay per connect (ignored by network.backfill).
     * When a relay hits the cap the fetched events are still ingested, but its cursor is not
     * advanced, so the remainder is retried on the next connect. Defaults to 50.
     */
    backfillMaxPages?: number;
}
/** Options for creating a new GroupsManager */
export type GroupsManagerOptions = {
    /** The account database and per-group databases. */
    database: MarmotDatabase;
    /** The signer used for the clients identity */
    signer: EventSigner;
    /** The nostr relay pool to use for the client */
    network: NostrNetworkInterface;
    /** Optional forensic audit sink inherited by groups. Omitted by default. */
    audit?: AuditSink;
    /** Required when `audit` is set; contains stable engine/account/session metadata. */
    auditContext?: AuditContextOptions;
    /** The crypto provider to use for cryptographic operations */
    cryptoProvider?: CryptoProvider;
    /**
     * Convergence policy applied to every group (branch selection + the
     * `maxRewindCommits` rollback horizon). Keep the finite profile-1 default
     * for production. `Infinity` is an explicit debugging/forensics choice
     * that keeps arbitrarily old forks eligible and can retain unbounded evidence.
     */
    convergencePolicy?: ConvergencePolicy;
    /**
     * Ingestion-pool tuning applied to every group: max entries and max epoch-age
     * for undecryptable events held for retry. Raise both for a debugging tool
     * that aims to retain and process everything.
     */
    ingestionPool?: IngestionPoolOptions;
    /**
     * Injectable Nostr event verifier gating the live groups' 445 drain
     * (SEC-01): every inbound group-message event is verified before it
     * reaches `group.ingest()`. Defaults to applesauce's `verifyEvent`.
     */
    verifyEvent?: VerifyEventMethod;
    /** Maximum admitted image mutations per loaded group, including active work. Default 16. */
    maxPendingImageMutations?: number;
    /**
     * Where decrypted media and group images are cached; default
     * {@link memoryMediaCache} (64 MiB).
     */
    mediaCache?: MediaCacheBackend;
};
/** Events emitted by {@link GroupsManager} */
export type GroupsManagerEvents = {
    /** Emitted after the loaded set or any loaded group snapshot changes. */
    changed: (snapshots: readonly MarmotGroupSnapshot[]) => void;
    /** Emitted when the set of loaded groups changes */
    updated: (groups: MarmotGroup[]) => void;
    /** Emitted when a group is loaded from the store */
    loaded: (group: MarmotGroup) => void;
    /** Emitted when a new group is created */
    created: (group: MarmotGroup) => void;
    /** Emitted when a group is imported from a ClientState object */
    imported: (group: MarmotGroup) => void;
    /** Emitted when a group is joined */
    joined: (group: MarmotGroup) => void;
    /** Emitted when a group is unloaded */
    unloaded: (groupId: Uint8Array) => void;
    /** Emitted when a group is destroyed */
    destroyed: (groupId: Uint8Array) => void;
    /** Emitted when the client leaves a group via self-remove proposal events */
    left: (groupId: Uint8Array) => void;
    /**
     * Emitted when an inbound commit removed the client from a group — an admin's
     * involuntary Remove, or a peer committing the client's own self_remove. The
     * group's local state is kept as a `removedFromGroup` tombstone; the app may
     * call {@link GroupsManager.destroy} to purge it.
     */
    removed: (groupId: Uint8Array) => void;
    /** Emitted once for the selected, durably recorded terminal commit. */
    disbanded: (groupId: Uint8Array, evidence: GroupDisbandedEvent) => void;
    /**
     * Emitted when {@link GroupsManager.loadAll} skips a stored group that failed
     * to load. The other groups still load; `get()` on this group keeps failing
     * until its storage is repaired or the group is destroyed.
     */
    loadFailed: (groupId: Uint8Array, error: unknown) => void;
    /**
     * Emitted by a live group (see {@link GroupsManager.connect}) when a received
     * transport event could not be read (e.g. an epoch beyond the retained
     * rewind horizon). Lets the app surface dropped events instead of the
     * connection loop logging them.
     */
    unreadable: (groupId: Uint8Array, event: NostrEvent) => void;
    /**
     * Emitted by a live group (see {@link GroupsManager.connect}) when an inbound
     * kind-445 event is rejected at the trust boundary — before it ever
     * reaches `group.ingest()` — for an invalid signature or a malformed `h`
     * tag (SEC-01/WIRE-02).
     */
    rejected: (groupId: Uint8Array, event: NostrEvent, reason: RejectReason) => void;
    /** Every connected group result, including timer-driven invalidations, once. */
    ingestResult: (groupId: Uint8Array, result: DispositionedIngestResult) => void;
    /**
     * Emitted when a group's live state changes: `true` once
     * {@link GroupsManager.connect} enables it, `false` when it is disconnected,
     * unloaded, destroyed, left, removed or disbanded.
     */
    liveChanged: (groupId: Uint8Array, live: boolean) => void;
    /**
     * Emitted when the transport ended a live group's subscription, or an
     * attempt to backfill and subscribe failed: `error` is what it failed
     * with, or undefined when the subscription completed. The group backfills
     * from its stored cursors and resubscribes after a short delay.
     */
    subscriptionEnded: (groupId: Uint8Array, error?: unknown) => void;
};
/**
 * Orchestrates the lifecycle of {@link MarmotGroup} instances. Delegates
 * in-memory caching and store hydration to an internal `GroupRegistry` and group
 * construction to an internal `GroupFactory`, layering the public lifecycle events
 * (created/imported/joined/destroyed/left) and the send/ingest facade on top.
 */
export declare class GroupsManager extends EventEmitter<GroupsManagerEvents> {
    #private;
    /** The backend storing serialized group state bytes */
    /** The account database and per-group databases. */
    readonly database: MarmotDatabase;
    /** The signer used for the clients identity */
    readonly signer: EventSigner;
    /** The nostr relay pool to use for the client */
    readonly network: NostrNetworkInterface;
    /** Crypto provider for cryptographic operations */
    cryptoProvider: CryptoProvider;
    /**
     * The media cache shared by `client.media` and group images.
     *
     * @internal
     */
    readonly mediaStore: MediaCacheStore;
    /** Synchronous UI snapshots of loaded groups; stable until `changed`. No storage reads. */
    get snapshot(): readonly MarmotGroupSnapshot[];
    constructor(options: GroupsManagerOptions);
    /** Returns the list of currently loaded group instances */
    get loaded(): MarmotGroup[];
    /** Releases every group and connection without deleting persisted state. */
    dispose(): void;
    /** Lists all persisted group IDs, decoded from their hex storage keys. */
    listIds(): Promise<Uint8Array[]>;
    /** Checks if a group exists in the backend */
    has(groupId: Uint8Array | string): Promise<boolean>;
    /** Gets a group from cache or loads it from store */
    get(groupId: Uint8Array | string): Promise<MarmotGroup>;
    /** Returns the protocol session for a loaded or persisted group. */
    session(groupId: Uint8Array | string): Promise<GroupSession>;
    /** Upload opaque encrypted bytes, then submit guarded metadata through MLS. */
    replaceGroupImage(groupId: Uint8Array | string, bytes: Uint8Array, mediaType: string, profile: GroupImageProfile, options?: GroupImageOperationOptions): Promise<GroupImageMutationResult>;
    /** Clear canonical Blossom metadata; URL avatars and remote blobs remain. */
    clearGroupImage(groupId: Uint8Array | string, options?: GroupImageOperationOptions): Promise<GroupImageMutationResult>;
    /** Returns the runtime publisher for a loaded or persisted group. */
    runtime(groupId: Uint8Array | string): Promise<GroupRuntime>;
    /** Returns the complete group info/debug model for a loaded or persisted group. */
    info(groupId: Uint8Array | string): Promise<MarmotGroupInfo>;
    /**
     * Sends a session intent through the group, convergence-gated (B5): published
     * immediately when convergence is `Settled`, otherwise queued until the
     * quiescence window settles and the queue drains. Used by `commit`/`invite`
     * and direct application-message sends; `leave` bypasses the gate.
     */
    send(groupId: Uint8Array | string, intent: GroupSessionSendIntent): Promise<GroupPublishResult[]>;
    /**
     * Invites a user to a group from their KeyPackage event (kind 30443).
     *
     * Resolves the committing member from the manager's signer, builds an Add
     * commit intent via {@link createInviteIntent} (gated on the same injected
     * verifier as the 445/1059/30443 inbound boundaries — SEC-01/WIRE-01/
     * WIRE-02), and drives it through the group session/runtime. After the
     * commit acks, the runtime delivers a Welcome to the invitee via NIP-59
     * gift wrap.
     *
     * @returns Per-relay publish responses for the commit group event.
     * @throws Error if the event is not a KeyPackage kind, fails signature
     *   verification, has invalid required-tag cardinality, has an over-long
     *   or not-current Lifetime, or the credential identity does not match
     *   the event author.
     */
    invite(groupId: Uint8Array | string, keyPackageEvent: NostrEvent): Promise<Record<string, PublishResponse>>;
    /**
     * Creates a commit from proposals and publishes it to the group.
     *
     * Resolves the committing member from the manager's signer, builds a `commit`
     * intent, and drives it through the group session/runtime. See
     * {@link GroupSessionSendIntent} for how `extraProposals`, `proposalRefs`, and
     * `welcomeRecipients` are interpreted. Requires a group admin.
     *
     * @returns Per-relay publish responses for the commit group event.
     */
    commit(groupId: Uint8Array | string, options?: Omit<Extract<GroupSessionSendIntent, {
        kind: "commit";
    }>, "kind" | "actorPubkey">): Promise<Record<string, PublishResponse>>;
    /** Ingests group transport events through the group's protocol session. */
    ingest(groupId: Uint8Array | string, events: NostrEvent[], options?: {
        maxRetries?: number;
    }): AsyncGenerator<DispositionedIngestResult>;
    /**
     * Loads all groups from the store and returns the ones that loaded. Groups
     * that fail to load are skipped and reported through `loadFailed`.
     */
    loadAll(): Promise<MarmotGroup[]>;
    /**
     * Makes a group live: backfills its kind-445 transport events (by `#h`
     * routing tag) from the stored per-relay cursors, drains them through
     * {@link MarmotGroup.ingest}, then opens a live subscription that ingests
     * each subsequent event. Inbound events are verified and de-duplicated;
     * unreadable ones surface via the `unreadable` event.
     *
     * A live group follows its route: when a commit changes its relays or
     * routing id, it backfills from the new relays and resubscribes. When the
     * transport ends the subscription, it does the same after a short delay
     * (see `subscriptionEnded`).
     *
     * Idempotent: connecting a live group does nothing, and concurrent calls
     * share one connection. Resolves once the group is live and its route is
     * backfilled and subscribed, or once it stops being live (for example a
     * {@link disconnect} during the backfill). Removed and disbanded groups do
     * not go live. Live state is kept in memory only: after a restart, connect
     * the groups the app wants.
     */
    connect(groupId: Uint8Array | string, options?: ConnectOptions): Promise<void>;
    /** Stops a group's live subscription. Does nothing if it isn't live. */
    disconnect(groupId: Uint8Array | string): void;
    /** Whether a group is live: connected, and not disconnected since. */
    isLive(groupId: Uint8Array | string): boolean;
    /** The loaded groups that are live. */
    get live(): MarmotGroup[];
    /**
     * Connects every loaded group (see {@link connect}) and keeps connecting
     * groups that are loaded, created, imported or joined later, until
     * {@link disconnectAll}. Idempotent; groups that are already live keep
     * their options. To keep only some groups live, leave this off and call
     * `connect()`/`disconnect()` per group.
     */
    connectAll(options?: ConnectOptions): void;
    /** Disconnects every group and stops connecting new ones. */
    disconnectAll(): void;
    /**
     * Persists and caches a group built from a {@link ClientState}, emitting
     * the given lifecycle event. Used by higher-level flows (e.g. joining from
     * a welcome message) that construct ClientStates themselves.
     *
     * @param state - The ClientState to adopt
     * @returns The persisted and cached MarmotGroup
     * @throws Error if a group with the same id already exists
     */
    adoptClientState(state: ClientState, options?: {
        /** Which lifecycle event to emit. Defaults to `"imported"`. */
        emit?: "imported" | "joined";
        /** Runs after duplicate rejection while adoption for this group is serialized. */
        beforeAdopt?: () => Promise<void>;
    }): Promise<MarmotGroup>;
    /**
     * Imports a new group from a {@link ClientState} object, persisting it to
     * the store and emitting `imported`.
     */
    import(state: ClientState): Promise<MarmotGroup>;
    /**
     * Joins a group from a decoded MLS {@link Welcome} using locally held key
     * package candidates (produced by `KeyPackageManager.selectForWelcome`).
     *
     * Mirrors the darkmatter engine `do_join_welcome`: the KeyPackageRef→private
     * bundle match and the MLS join happen here, in the group layer, not in the
     * composition root. Tries candidates in priority order, then requires the
     * joined GroupContext to classify as the current `0x8009` profile
     * (rejecting legacy, mixed, and neither) and every member leaf's proof to
     * validate against the group ciphersuite — both before adopting state, per
     * `refs/marmot/app-components/account-identity-proof-v2.md` "Migration from
     * v1" — then adopts the resulting state and emits `joined`.
     *
     * @returns The joined group and the KeyPackageRef that was consumed (so the
     *   caller can mark it used), or `consumedKeyPackageRef: null` if none matched.
     */
    joinFromWelcome(options: {
        welcome: Welcome;
        candidates: WelcomeKeyPackageCandidate[];
        ciphersuiteImpl: CiphersuiteImpl;
        /** Records durable cleanup intent only after validation and duplicate rejection. */
        beforeAdopt?: (groupId: Uint8Array, keyPackageRef: Uint8Array, adoptionId: string) => Promise<void>;
    }): Promise<{
        group: MarmotGroup;
        consumedKeyPackageRef: Uint8Array | null;
    }>;
    /** Unloads a group from the client but does not remove it from the store */
    unload(groupId: Uint8Array | string): Promise<void>;
    /** Destroys a group and purges the group history */
    destroy(groupId: Uint8Array | string): Promise<void>;
    /**
     * Leaves a group by publishing a self-remove proposal and purging all
     * local group data from storage. The group stays listed with status `left`
     * until {@link destroy} removes that record or a new Welcome rejoins it.
     *
     * At least one relay must acknowledge the proposals before local state is
     * destroyed. If no relay acks, an error is thrown and local state is
     * preserved so the caller can retry.
     *
     * Admins cannot self-remove: an admin first leaves the admin list (another
     * admin must remain), and the last admin can disband the group instead.
     *
     * @param groupId - The group ID as a hex string or Uint8Array.
     * @returns The relay publish responses for the leave proposal event(s).
     */
    leave(groupId: Uint8Array | string): Promise<Record<string, PublishResponse>>;
    /** Creates a new simple group */
    create(name: string, options?: CreateGroupOptions): Promise<MarmotGroup>;
    /**
     * Watches for changes to the groups in the store.
     * Returns an async generator that yields the current list of groups
     * whenever the store changes.
     */
    watch(options?: {
        /** Watch loaded groups and their UI state without loading storage. Call loadAll() to hydrate first. */
        includeStateChanges?: boolean;
        signal?: AbortSignal;
    }): AsyncGenerator<MarmotGroup[]>;
}
