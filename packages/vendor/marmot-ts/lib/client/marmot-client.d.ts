import { Rumor } from "applesauce-common/helpers/gift-wrap";
import { EventSigner } from "applesauce-core";
import { Capabilities, CryptoProvider, GroupInfo, Welcome } from "../vendor/ts-mls/index.js";
import type { ConvergencePolicy } from "../core/convergence.js";
import type { IngestionPoolOptions } from "../engine/ingestion-pool.js";
import type { AuditContextOptions, AuditSink } from "../audit/index.js";
import type { MarmotDatabase } from "./storage/database/types.js";
import { MarmotGroup } from "./group/marmot-group.js";
import { GroupsManager } from "./groups-manager.js";
import { MediaManager } from "./media-manager.js";
import type { MediaBlobTransport } from "./group/media-transfer.js";
import type { MediaCacheBackend } from "./media/media-cache.js";
import { InviteManager, type UnreadInvite } from "./invite-manager.js";
import { KeyPackageManager, type KeyPackageManagerOptions, type ListedKeyPackage } from "./key-package-manager.js";
import type { NostrNetworkInterface } from "./nostr-interface.js";
import { type VerifyEventMethod } from "./verify.js";
/** Decrypted group metadata previewed from a Welcome before joining. */
export interface WelcomePreviewGroup {
    name: string;
    description: string;
    adminPubkeys: string[];
    relays: string[];
}
/**
 * Everything that can be surfaced about an invite *before* committing to join —
 * see {@link MarmotClient.previewWelcome}. The rumor-level fields decode without
 * key material; `group` requires decrypting the Welcome with a held KeyPackage
 * and is null when none matches or the decode fails.
 */
export interface WelcomePreview {
    /** Group relay URLs from the Welcome's `relays` tag. */
    relays: string[];
    /** Kind-30443 KeyPackage event id this Welcome consumed, if tagged. */
    keyPackageEventId?: string;
    /** MLS cipher suite id from the Welcome struct. */
    cipherSuite?: number;
    /** Number of recipients the Welcome targets. */
    recipientCount?: number;
    /** Hex MLS group ID from the decrypted GroupInfo. */
    groupId?: string;
    /** Epoch of the Welcome's GroupInfo; the group may have advanced since. */
    epoch?: bigint;
    /** Decrypted group metadata, or null when unavailable. */
    group: WelcomePreviewGroup | null;
}
/** An unread invite annotated with whether we can act on it (see {@link MarmotClient.watchInvites}). */
export interface AnnotatedInvite {
    invite: UnreadInvite;
    /** True iff we still hold the KeyPackage the Welcome is addressed to. */
    joinable: boolean;
}
export type MarmotClientOptions = {
    /**
     * The signer used for the client's Nostr identity. Also signs the kind-450
     * account identity proof carried by every KeyPackage and leaf this client
     * creates.
     */
    signer: EventSigner;
    /** The capabilities to use for the client */
    capabilities?: Capabilities;
    /**
     * Where the client persists everything: one database per group (protocol
     * state, fork history, ingest ledgers, lifecycle records and decrypted
     * messages) plus an account database (key packages including private keys,
     * invites and the group list). See {@link MarmotDatabase} for the adapter
     * contract. Use {@link memoryDatabase} only for tests and demos.
     */
    database: MarmotDatabase;
    /**
     * Convergence policy applied to every group: branch selection and the
     * `maxRewindCommits` rollback horizon. Keep the finite profile-1 default
     * ({@link DEFAULT_CONVERGENCE_POLICY}) for production. `Infinity` is an
     * explicit debugging/forensics choice that keeps arbitrarily old forks
     * eligible and can retain unbounded evidence; the horizon does not guarantee
     * pruning of every full-history tree record.
     */
    convergencePolicy?: ConvergencePolicy;
    /**
     * Ingestion-pool tuning applied to every group: max entries and max epoch-age
     * for undecryptable events held and retried as history grows. Defaults bound
     * it; a debugging tool that retains and processes everything can raise both
     * (e.g. a large `maxSize` and a very large `maxRewindCommits`).
     */
    ingestionPool?: IngestionPoolOptions;
    /** The crypto provider to use for cryptographic operations */
    cryptoProvider?: CryptoProvider;
    /** Load a persisted installation signing identity for KeyPackages. */
    getSignatureKeyPair?: KeyPackageManagerOptions["getSignatureKeyPair"];
    /** The nostr relay pool to use for the client. Should implement GroupNostrInterface for group operations. */
    network: NostrNetworkInterface;
    /** Optional forensic audit sink inherited by groups. Omitted by default. */
    audit?: AuditSink;
    /** Required when `audit` is set; contains stable engine/account/session metadata. */
    auditContext?: AuditContextOptions;
    /**
     * Injectable Nostr event verifier gating the inbound trust boundary (SEC-01)
     * across all three entry points: the 445 group-message drain, the 1059
     * gift-wrap ingest, and the 30443 KeyPackage publish/track path. Defaults to
     * applesauce's `verifyEvent` (real BIP-340 Schnorr signature verification).
     * Callers that trust their event source upstream (e.g. already verified by
     * a relay pool) may inject `fakeVerifyEvent` instead, or supply a
     * native/WASM verifier for performance — do not introduce a separate
     * boolean skip-verification flag.
     */
    verifyEvent?: VerifyEventMethod;
    /**
     * Default `d` tag value (slot identifier) for key package events.
     * Used by {@link KeyPackageManager.create} when no explicit `d` is passed.
     * Generate 32 random bytes once and persist their 64-character lowercase hex
     * encoding so key packages share a stable addressable slot on relays.
     */
    clientId?: string;
    /**
     * Blob transport for {@link MarmotClient.media}. Defaults to
     * `createBlossomMediaTransport({ signer })`, which only contacts HTTPS
     * servers on public hosts.
     */
    mediaTransport?: MediaBlobTransport;
    /**
     * Where `client.media` keeps decrypted media and group images, for as long
     * as their messages are stored. Defaults to {@link memoryMediaCache}
     * (64 MiB, evicted least-recently-used). A persistent backend holds
     * plaintext of private messages: protect it like the database.
     */
    mediaCache?: MediaCacheBackend;
};
export declare class MarmotClient {
    /** The signer used for the clients identity */
    readonly signer: EventSigner;
    /**
     * The capabilities passed in the options, or else {@link defaultCapabilities},
     * which lists the ciphersuites of the default crypto provider. Without
     * explicit capabilities, generated KeyPackages advertise exactly the
     * ciphersuites the configured `cryptoProvider` supports.
     */
    readonly capabilities: Capabilities;
    /** The nostr relay pool to use for the client */
    readonly network: NostrNetworkInterface;
    /** Manages key package lifecycle: local storage, publishing, and rotation */
    readonly keyPackages: KeyPackageManager;
    /** Manages group lifecycle: persistence, caching, creation, loading, leaving */
    readonly groups: GroupsManager;
    /** Manages invite lifecycle: ingestion, decryption, and storage */
    readonly invites: InviteManager;
    /** Sends, lists and downloads encrypted media attachments in groups. */
    readonly media: MediaManager;
    /** The client's account and per-group databases. */
    readonly database: MarmotDatabase;
    /** Crypto provider for cryptographic operations */
    cryptoProvider: CryptoProvider;
    constructor(options: MarmotClientOptions);
    /**
     * Releases loaded groups and their connections and revokes media object
     * URLs, without deleting persisted state. Safe to call repeatedly. The
     * injected database, network and media cache remain owned by the caller
     * and are not closed.
     *
     * Do not reuse this client after disposal. Caller-owned invite listeners and
     * watchers should still be stopped with their handles or AbortSignals.
     */
    dispose(): void;
    /**
     * Reads the {@link GroupInfo} from a Welcome rumor without joining the group.
     *
     * Finds the local key package that matches one of the welcome's recipient slots,
     * then decrypts the group info using that key package. Useful for previewing
     * group metadata (name, relays, admins) before deciding to join.
     *
     * @param welcomeRumor - The decrypted kind 444 welcome rumor
     * @returns The decrypted GroupInfo, or null if no matching key package is found or decryption fails
     */
    readInviteGroupInfo(welcomeRumor: Rumor | Welcome): Promise<GroupInfo | null>;
    /**
     * Whether we still hold the private KeyPackage a Welcome is addressed to —
     * i.e. whether {@link joinGroupFromWelcome} can succeed for this invite.
     * Accepting an invite whose KeyPackage we no longer hold (e.g. it rotated
     * away) would fail with "No matching KeyPackage found". Never throws: an
     * unparseable Welcome yields `false`.
     */
    canJoinInvite(invite: UnreadInvite): Promise<boolean>;
    /**
     * Decodes everything showable about an invite *before* committing to join.
     * Rumor-level fields (relays, KeyPackage event id, cipher suite, recipient
     * count) decode without key material; the `group` block requires decrypting
     * the Welcome with a held KeyPackage via {@link readInviteGroupInfo} and is
     * null when we don't hold it. Never throws — a malformed Welcome or failed
     * preview just yields the fields it could read.
     */
    previewWelcome(invite: UnreadInvite): Promise<WelcomePreview>;
    /**
     * Like {@link InviteManager.watchUnread}, but annotates each invite with
     * whether it's {@link canJoinInvite | joinable}. Lets an app default to showing
     * only acceptable invites while still being able to reveal the rest.
     *
     * Pass an AbortSignal to stop watching. Abort, return, throw, and async
     * disposal release listeners and interrupt pending reads without another event.
     * Abandoned reads may finish internally; their results are ignored.
     */
    watchInvites(options?: {
        signal?: AbortSignal;
    }): AsyncGenerator<AnnotatedInvite[]>;
    /**
     * Joins a group from a Welcome message received via NIP-59 gift wrap.
     *
     * This method:
     * 1. Decodes the Welcome message from the kind 444 event
     * 2. Finds the matching local KeyPackage private material from the store
     * 3. Calls ts-mls joinGroup() to create a new ClientState
     * 4. Persists the resulting ClientState via `this.groups.adoptClientState()`
     * 5. Finalizes a durable consumption receipt: retires single-use private
     *    material and retains reusable packages marked as used
     * 6. Publishes a fresh KeyPackage into the consumed package's slot
     *    ({@link KeyPackageManager.replaceConsumed}); a failed publish is logged
     *    and leaves `replacementKeyPackage` undefined
     * 7. Returns a MarmotGroup instance
     *
     * When `replacementKeyPackage` is undefined, call
     * `client.keyPackages.ensurePublished()` so the account stays invitable.
     *
     * @returns The joined group, the consumed KeyPackageRef, and the slot's
     *   replacement KeyPackage
     * @throws Error if no matching KeyPackage is found or if joining fails
     */
    joinGroupFromWelcome(options: {
        /** The unwrapped kind 444 rumor event containing the Welcome message */
        welcomeRumor: Rumor;
    }): Promise<{
        group: MarmotGroup;
        /** The KeyPackageRef the Welcome consumed. */
        consumedKeyPackageRef: Uint8Array | null;
        /** The unused KeyPackage now published in the consumed package's slot. */
        replacementKeyPackage?: ListedKeyPackage;
    }>;
}
