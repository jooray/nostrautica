import { EventSigner } from "applesauce-core";
import { NostrEvent } from "applesauce-core/helpers/event";
import { EventEmitter } from "eventemitter3";
import { CiphersuiteName, CryptoProvider, PrivateKeyPackage, Welcome } from "../vendor/ts-mls/index.js";
import type { MarmotAccountDatabase } from "./storage/database/types.js";
import { type KeyPackagePublisherOptions } from "./key-package-publisher.js";
import { ListedKeyPackage, LocalKeyPackage, StoredKeyPackage, WelcomeKeyPackageCandidate } from "./storage/key-package-store.js";
import { NostrNetworkInterface } from "./nostr-interface.js";
import { type RejectReason, type VerifyEventMethod } from "./verify.js";
export { KeyPackageStore, type KeyPackageStoreEvents, type ListedKeyPackage, type LocalKeyPackage, type StoredKeyPackage, type TrackedKeyPackage, type WelcomeKeyPackageCandidate, } from "./storage/key-package-store.js";
export { KeyPackagePublisher, KeyPackagePublishError, type KeyPackagePublisherOptions, } from "./key-package-publisher.js";
/**
 * Thrown by {@link KeyPackageManager.create} when no relay URLs are provided.
 * Callers can catch this specifically to prompt the user for relay configuration.
 */
export declare class MissingRelayError extends Error {
    constructor();
}
/**
 * Thrown by {@link KeyPackageManager.create} when no slot identifier (`d` tag)
 * can be determined — neither passed in options nor set as `clientId` on the
 * manager. Set `clientId` on the manager or pass `d` in the options.
 */
export declare class MissingSlotIdentifierError extends Error {
    constructor();
}
/**
 * Thrown by {@link KeyPackageManager.rotate} when the given key package
 * reference is not found in the local store.
 */
export declare class KeyPackageNotFoundError extends Error {
    constructor(refHex: string);
}
/**
 * Thrown by {@link KeyPackageManager.rotate} when no relay URLs can be
 * determined for the replacement key package — neither passed explicitly
 * nor recoverable from the old package's local publication routes.
 */
export declare class KeyPackageRotatePreconditionError extends Error {
    constructor();
}
/** Options for creating a new key package */
export type CreateKeyPackageOptions = {
    /** Relay URLs where the key package event will be published (required) */
    relays: string[];
    /**
     * Addressable slot identifier (`d` tag value) for the kind 30443 event.
     * If omitted, falls back to the manager's `clientId`. Throws
     * {@link MissingSlotIdentifierError} if neither is available.
     */
    identifier?: string;
    /** Ciphersuite to use (default: MLS_128_DHKEMX25519_AES128GCM_SHA256_Ed25519) */
    ciphersuite?: CiphersuiteName;
    /** Whether to include the canonical reusable KeyPackage component (default: true) */
    isLastResort?: boolean;
    /** Client identifier string to include in the key package event */
    client?: string;
    /** Whether to include the NIP-70 protected tag on the event */
    protected?: boolean;
};
/** Options for rotating a key package */
export type RotateKeyPackageOptions = {
    /**
     * Relay URLs for the new key package event.
     * If omitted, the locally stored publication routes of the old key package are reused.
     */
    relays?: string[];
    /**
     * Addressable slot identifier (`d` tag value) for the replacement event.
     * If omitted, the `d` from the stored entry is reused (preferred). If the
     * stored entry has no `d`, a fresh random value is generated.
     */
    d?: string;
    /** Ciphersuite to use for the new key package */
    ciphersuite?: CiphersuiteName;
    /** Whether to include the canonical reusable KeyPackage component (default: true) */
    isLastResort?: boolean;
    /** Client identifier string to include in the new key package event */
    client?: string;
    /** Whether to include the NIP-70 protected tag on the new event */
    protected?: boolean;
};
export type KeyPackageManagerEvents = {
    /** Emitted when a key package is stored locally */
    added: (keyPackage: StoredKeyPackage) => void;
    /** Emitted when a key package is removed from local storage */
    removed: (keyPackageRef: Uint8Array) => void;
    /** Emitted when a key package is updated */
    updated: (keyPackage: StoredKeyPackage) => void;
    /** Emitted when a key package publish is recorded (own publish or observed relay event) */
    published: (refHex: string, eventId: string, relays: string[]) => void;
    /**
     * Emitted when an inbound kind-30443 KeyPackage event is rejected at the
     * trust boundary in {@link KeyPackageManager.track} — invalid signature,
     * required-tag cardinality violation, or Lifetime cap/current failure
     * (SEC-01/WIRE-01/WIRE-02) — before it is ever persisted.
     */
    rejected: (event: NostrEvent, reason: RejectReason) => void;
};
/** Options for creating a new KeyPackageManager */
export type KeyPackageManagerOptions = {
    /** The account database; key packages (with private keys) live in `keyPackages`. */
    database: MarmotAccountDatabase;
    /**
     * Confirms durable adoption on startup/retry. When `adoptionTag` is supplied,
     * require the group's persisted Welcome adoption IDs to contain it and
     * canonical state or a disband tombstone to exist. Retain IDs across rejoins
     * and disband so delayed retirement can still finish.
     */
    hasAdoptedGroup?: (groupId: Uint8Array, adoptionTag?: string) => Promise<boolean>;
    /** Default `d` tag value for {@link KeyPackageManager.create} and {@link KeyPackageManager.rotate}. Falls back to this when no explicit `d` is passed. */
    clientId?: string;
    /** The signer used for the clients identity */
    signer: EventSigner;
    /** The nostr relay pool to use for the client. Should implement GroupNostrInterface for group operations. */
    network: NostrNetworkInterface;
    /** The crypto provider to use for cryptographic operations */
    cryptoProvider?: CryptoProvider;
    /** Capabilities to advertise in generated key packages. */
    capabilities?: KeyPackagePublisherOptions["capabilities"];
    /** Load a persisted installation signing identity. */
    getSignatureKeyPair?: KeyPackagePublisherOptions["getSignatureKeyPair"];
    /**
     * Injectable Nostr event verifier for the 30443 KeyPackage trust boundary
     * (SEC-01). Defaults to applesauce's `verifyEvent`. Stored for the
     * inbound-verify gate on `track()`/publish-record paths.
     */
    verifyEvent?: VerifyEventMethod;
};
/**
 * Manages the full lifecycle of MLS key packages — local private material and
 * the Nostr kind-30443 events that advertise this client to potential inviters.
 *
 * A thin coordinator over a {@link KeyPackageStore} (persistence) and a
 * {@link KeyPackagePublisher} (the sign/publish boundary).
 */
export declare class KeyPackageManager extends EventEmitter<KeyPackageManagerEvents> {
    #private;
    /**
     * Default slot identifier (`d` tag value) used by {@link create} when no
     * explicit `d` is passed in options. Generate 32 random bytes once and persist
     * their 64-character lowercase hex encoding so key packages share a single
     * addressable slot on relays.
     */
    readonly clientId: string | undefined;
    constructor(options: KeyPackageManagerOptions);
    /**
     * Adds a {@link LocalKeyPackage} to local storage. Delegates to
     * {@link KeyPackageStore.add}.
     *
     * @returns The storage key (hex ref string)
     */
    add(keyPackage: Pick<LocalKeyPackage, "publicPackage" | "privatePackage"> & Partial<Pick<LocalKeyPackage, "published" | "identifier" | "publicationRelays">>): Promise<string>;
    /**
     * Creates a new key package, stores the private material locally, signs and
     * publishes a kind 30443 addressable event to the specified relays, and
     * records the event.
     *
     * The `d` (slot identifier) is resolved in order:
     * 1. `options.identifier` (explicit)
     * 2. `this.clientId` (manager default)
     * 3. Throws {@link MissingSlotIdentifierError}
     *
     * @param options - Creation options, including required relay URLs
     * @returns The stored key package (without private material)
     * @throws {MissingRelayError} if relays is empty
     * @throws {MissingSlotIdentifierError} if no slot identifier can be determined
     */
    create(options: CreateKeyPackageOptions): Promise<ListedKeyPackage>;
    /**
     * Ensures the requested slot has at least one unused, current KeyPackage published,
     * so peers can always invite it. A no-op (returning the existing unused
     * current KeyPackage) when a recorded publication covers the requested relay
     * set. An unpublished bundle is retried with the same key material. Changed
     * destinations receive the existing signed event, preserving its address and ID.
     *
     * Local selection requires the signed leaf lifetime to include the current
     * time (inclusive bounds, without inbound clock-skew grace) and fit the
     * protocol range cap. Publication freshness is separate from lifetime validity.
     * Replacing an expired package does not retire its stored private material.
     *
     * Stored entries flagged `nonCurrent` (D-09) — for example a KeyPackage
     * published by a pre-v2 release that lacks a valid `0x8009` proof — are
     * skipped and left stored as-is; nothing is deleted and no relay deletion
     * event is published. Their kind-30443 events therefore stay discoverable on
     * relays, and a peer's invite that picks one will fail, until {@link purge}
     * publishes a NIP-09 deletion for them — call it explicitly when migrating.
     *
     * @returns The existing unused current KeyPackage, or the freshly created one.
     */
    ensurePublished(options: CreateKeyPackageOptions): Promise<ListedKeyPackage>;
    /**
     * Publishes a fresh KeyPackage into the slot of a consumed one, on the
     * relays the consumed one was published to (`foundation/key-packages.md`,
     * "Refreshing a slot"). The new kind-30443 event replaces the consumed one
     * on those relays, so inviters stop selecting it. The consumed package's
     * private material is kept for Welcomes already in flight.
     *
     * Delegates to {@link ensurePublished}, so a slot that already holds an
     * unused current KeyPackage gets no new one.
     *
     * Deviation from MDK: MDK marks the replacement due and retries it from its
     * maintenance loop, deleting the consumed private material after a grace
     * period. Here the caller publishes once; a failed publish is retried by the
     * next {@link ensurePublished}, and the material stays until removed.
     *
     * @returns The slot's unused KeyPackage, or `undefined` when `ref` is not a
     *   used KeyPackage this client published.
     */
    replaceConsumed(ref: Uint8Array | string): Promise<ListedKeyPackage | undefined>;
    /**
     * Rotates a key package: publishes a new kind 30443 event (reusing the same
     * `d` slot so relays replace the old event automatically), then removes the
     * old private key material.
     *
     * Kind-30443 published events do not need explicit deletion — the new event
     * supersedes them on relays.
     *
     * @param ref - The key package reference of the key package to rotate
     * @param options - Options for the new key package
     * @returns The new stored key package (without private material)
     * @throws {KeyPackageNotFoundError} if the key package ref is not found in the local store
     * @throws {KeyPackageRotatePreconditionError} if no relay URLs can be determined for the new key package
     */
    rotate(ref: Uint8Array | string, options?: RotateKeyPackageOptions): Promise<ListedKeyPackage>;
    /**
     * Removes a key package from local private key storage only.
     *
     * Does not publish a relay deletion and does not touch publish records.
     * Use when the key package was never published, or when relay cleanup has
     * already been handled separately.
     *
     * @param ref - The key package reference to remove
     */
    remove(ref: Uint8Array | string): Promise<void>;
    /**
     * Completely purges one or more key packages: publishes a NIP-09 deletion
     * for all known relay event IDs, removes local private key material, and
     * clears the publish records.
     *
     * @param refs - One or more key package references (hex string or Uint8Array)
     */
    purge(refs: Uint8Array | string | Array<Uint8Array | string>): Promise<void>;
    /**
     * Observes a Nostr event and, if it is a kind 30443 key package event that
     * passes the trust boundary (SEC-01/WIRE-01/WIRE-02), records it in the
     * store. Non-key-package events are silently ignored. Events that fail the
     * boundary — invalid signature, non-singleton/invalid `d`/`i`/
     * `mls_protocol_version`, an over-long or not-current KeyPackage Lifetime,
     * an undecodable body, or an `i` tag that does not match the recomputed
     * ref — are rejected: a `rejected` event is emitted with a typed
     * {@link RejectReason} (except for the last two, which the underlying
     * {@link KeyPackageStore.addPublished} chokepoint throws on and this
     * method converts to a `false` return without an emit).
     *
     * @param event - Any Nostr event; non-key-package events are silently ignored
     * @param relays - Locally known observation/publication destinations for future cleanup.
     * @returns `true` if the event was recorded, `false` if ignored or rejected
     */
    track(event: NostrEvent, relays?: readonly string[]): Promise<boolean>;
    /**
     * Lists all locally stored key packages, each enriched with their published
     * Nostr events. Entries lacking a valid current account identity proof
     * (`0x8009`) carry `nonCurrent: true` (D-09) — see {@link ensurePublished}.
     */
    list(): Promise<ListedKeyPackage[]>;
    /** Returns the number of locally stored key packages. */
    count(): Promise<number>;
    /** Checks whether a key package exists in local private key storage. */
    has(ref: Uint8Array | string): Promise<boolean>;
    /** Retrieves the full key package from the store. */
    get(ref: Uint8Array | string): Promise<StoredKeyPackage | null>;
    /**
     * Retrieves the private key material for a key package.
     * Used internally by {@link MarmotClient} when processing Welcome messages.
     *
     * @param ref - The key package reference
     * @returns The private key package, or null if not found
     */
    getPrivateKey(ref: Uint8Array | string): Promise<PrivateKeyPackage | null>;
    /**
     * Selects the locally-held key packages that could receive a given Welcome,
     * ordered with the RFC 9420 KeyPackageRef matches first.
     *
     * Filters to packages whose ciphersuite matches the Welcome and for which
     * local private material is held, computes whether each package's ref matches
     * one of the Welcome's encrypted secrets, and returns the matching packages
     * before the non-matching ones so `GroupsManager.joinFromWelcome` tries the
     * most likely candidate first. This is the TypeScript analog of the private
     * key-bundle lookup the darkmatter engine performs inside `do_join_welcome`.
     *
     * @param welcome - The decoded MLS Welcome message.
     * @returns Candidate key packages in priority order (may be empty).
     */
    selectForWelcome(welcome: Welcome): Promise<WelcomeKeyPackageCandidate[]>;
    /**
     * Marks a key package as used by setting `used = true` on the stored entry.
     *
     * Does nothing if no entry is found for the given ref.
     *
     * @param ref - The key package reference
     */
    markUsed(ref: Uint8Array | string): Promise<void>;
    /** Records an intent after all Welcome checks and before durable adoption. */
    recordConsumption(groupId: Uint8Array, ref: Uint8Array, adoptionTag?: string): Promise<void>;
    /** Retries idempotent retirement for receipts backed by durable adopted groups. */
    finalizeConsumptions(): Promise<void>;
    /** Clears all entries (local and tracked) from the store. */
    clear(): Promise<void>;
    /**
     * Watches for any change to key packages or their published events.
     *
     * Yields the current snapshot on subscription, then re-yields on every
     * subsequent change.
     *
     * Pass an AbortSignal to stop watching. Abort, return, throw, and async
     * disposal release listeners and interrupt pending reads without another event.
     * Abandoned reads may finish internally; their results are ignored.
     */
    watchKeyPackages(options?: {
        signal?: AbortSignal;
    }): AsyncGenerator<ListedKeyPackage[]>;
}
