import { NostrEvent } from "applesauce-core/helpers/event";
import { EventEmitter } from "eventemitter3";
import { CryptoProvider, KeyPackage, PrivateKeyPackage } from "../../vendor/ts-mls/index.js";
import type { KeyPackageRow, MarmotAccountDatabase } from "./database/types.js";
/** Local transport destinations, never derived from signed event tags. */
export declare function normalizeKeyPackageRelays(relays: readonly string[]): string[];
/**
 * Maps a stored entry to its account-database row.
 * @internal
 */
export declare function keyPackageRow(ref: string, entry: StoredKeyPackage): KeyPackageRow;
/** Durable intent; never contains another copy of secret material. */
export type KeyPackageConsumptionReceipt = {
    groupId: Uint8Array;
    keyPackageRef: Uint8Array;
    /** Hex confirmation tag identifying this Welcome adoption, if known. */
    adoptionTag?: string;
};
/**
 * A key package that has local private material.
 *
 * Created when generating or importing a key package for which the private
 * keys are held locally. Narrow from {@link StoredKeyPackage} by checking
 * `privatePackage !== undefined`.
 */
export type LocalKeyPackage = {
    /** The calculated key package reference */
    keyPackageRef: Uint8Array;
    /** The public key package */
    publicPackage: KeyPackage;
    /** The private key package — its presence is the discriminant for a local entry */
    privatePackage: PrivateKeyPackage;
    /** Nostr kind-30443 addressable slot identifier (`d` tag value) */
    identifier?: string;
    /** Nostr kind-30443 events this key package has been published under */
    published?: NostrEvent[];
    /** Normalized local publication/observation destinations. Older entries omit this field. */
    publicationRelays?: string[];
    /** Whether this key package has been consumed (e.g. used to join a group). Undefined means unused. */
    used?: boolean;
    consumptionReceipts?: KeyPackageConsumptionReceipt[];
};
/**
 * A key package observed on relays for which no private material is held locally.
 *
 * Created when tracking a kind-30443 event from another device.
 * Enables cross-device deletion without requiring the private keys to be
 * present. The public key package is always present — events that cannot be
 * decoded are rejected as invalid.
 *
 * Narrow from {@link StoredKeyPackage} by checking `privatePackage === undefined`.
 */
export type TrackedKeyPackage = {
    /** The calculated key package reference */
    keyPackageRef: Uint8Array;
    /** The public key package, decoded from the kind-30443 event body */
    publicPackage: KeyPackage;
    /** Always undefined — the discriminant that identifies this as a tracked entry */
    privatePackage?: undefined;
    /** Nostr kind-30443 addressable slot identifier (`d` tag value) */
    identifier?: string;
    /** Nostr kind-30443 events this key package has been published under */
    published?: NostrEvent[];
    /** Normalized local publication/observation destinations. Older entries omit this field. */
    publicationRelays?: string[];
    /** Whether this key package has been consumed (e.g. used to join a group). Undefined means unused. */
    used?: boolean;
    consumptionReceipts?: KeyPackageConsumptionReceipt[];
};
/**
 * A stored key package — either a locally-held one (with private material) or
 * a tracked foreign one (without private material).
 *
 * Use `privatePackage` to narrow the type:
 *
 * ```ts
 * if (pkg.privatePackage !== undefined) {
 *   // pkg is LocalKeyPackage
 * } else {
 *   // pkg is TrackedKeyPackage
 * }
 * ```
 */
export type StoredKeyPackage = LocalKeyPackage | TrackedKeyPackage;
/**
 * A {@link LocalKeyPackage} without the private material, safe to expose in listings.
 *
 * `nonCurrent` is `true` when the stored KeyPackage lacks a valid current account identity
 * proof (`0x8009`) — for example a package built by a pre-v2 release with the legacy proof
 * extension. {@link KeyPackageManager.ensurePublished} does not pick such packages when
 * deciding whether a current one is already published, but the flag is informational
 * everywhere else: `selectForWelcome` still returns them as Welcome candidates, and
 * `rotate()`, `remove()`, `clear()`, and `purge()` act on them like any other entry. They are
 * never removed automatically, and their kind-30443 events stay discoverable on relays (so
 * peers' invites that pick them will fail) until `purge()` publishes a NIP-09 deletion.
 */
export type ListedKeyPackage = Omit<StoredKeyPackage, "privatePackage"> & {
    nonCurrent?: boolean;
};
/**
 * A locally-held key package selected as a candidate for joining from a
 * specific Welcome message. Produced by `KeyPackageManager.selectForWelcome`
 * and consumed by `GroupsManager.joinFromWelcome`.
 */
export type WelcomeKeyPackageCandidate = {
    /** The public key package to hand to `joinGroup`. */
    publicPackage: KeyPackage;
    /** The matching local private material. */
    privatePackage: PrivateKeyPackage;
    /** The RFC 9420 KeyPackageRef of this package. */
    keyPackageRef: Uint8Array;
    /** Whether this package's ref matches an encrypted secret in the Welcome. */
    hasMatchingSecret: boolean;
};
/** Events emitted by {@link KeyPackageStore} as its entries change. */
export type KeyPackageStoreEvents = {
    /** Emitted when a key package is stored locally */
    added: (keyPackage: StoredKeyPackage) => void;
    /** Emitted when a key package is removed from local storage */
    removed: (keyPackageRef: Uint8Array) => void;
    /** Emitted when a key package is updated */
    updated: (keyPackage: StoredKeyPackage) => void;
};
/**
 * Owns the persisted key package entries — the local private material and the
 * tracked kind-30443 events that advertise each package. Pure storage: it never
 * signs or publishes (that is {@link KeyPackagePublisher}'s job). Mirrors
 * darkmatter's `AccountSecretStore` seam.
 */
export declare class KeyPackageStore extends EventEmitter<KeyPackageStoreEvents> {
    #private;
    constructor(database: MarmotAccountDatabase, cryptoProvider?: CryptoProvider);
    /**
     * Adds a {@link LocalKeyPackage} to the store.
     *
     * @param keyPackage - Must include `publicPackage` and `privatePackage`.
     *   Optionally include `identifier` to persist the addressable slot identifier.
     * @returns The storage key (hex ref string)
     */
    add(keyPackage: Pick<LocalKeyPackage, "publicPackage" | "privatePackage"> & Partial<Pick<LocalKeyPackage, "published" | "identifier" | "publicationRelays">>): Promise<string>;
    /**
     * Appends a kind-30443 Nostr event to the `published` list of
     * the key package identified by `ref`. If no entry exists yet, a
     * {@link TrackedKeyPackage} is created by decoding the public key package
     * from the event body.
     *
     * Throws if the event body cannot be decoded as a valid key package, or if
     * the event's `i` tag (KeyPackageRef) does not match the decoded body.
     */
    addPublished(ref: string | Uint8Array, event: NostrEvent, relays?: readonly string[]): Promise<void>;
    /**
     * Retrieves the stored key package entry.
     * Returns any entry regardless of whether it has private material.
     */
    get(ref: Uint8Array | string): Promise<StoredKeyPackage | null>;
    /**
     * Removes a key package from the backend.
     */
    remove(ref: Uint8Array | string): Promise<void>;
    /**
     * Lists all {@link LocalKeyPackage} entries (those with private material),
     * without the private package itself.
     *
     * Classifies each entry's `nonCurrent` flag by running
     * `validateKeyPackageAccountIdentityProof` against its `publicPackage` — one BIP-340
     * verify per stored package.
     */
    list(): Promise<ListedKeyPackage[]>;
    /**
     * Lists all local key packages, oldest first, with their published events defaulted to an
     * empty array, suitable for emitting as a stable snapshot.
     */
    snapshot(): Promise<ListedKeyPackage[]>;
    /** Returns the number of locally stored key packages (those with private material). */
    count(): Promise<number>;
    /** Checks whether a key package with local private material exists. */
    has(ref: Uint8Array | string): Promise<boolean>;
    /**
     * Retrieves the private key material for a key package.
     *
     * @param ref - The key package reference
     * @returns The private key package, or null if not found
     */
    getPrivateKey(ref: Uint8Array | string): Promise<PrivateKeyPackage | null>;
    /**
     * Marks a key package as used by setting `used = true` on the stored entry.
     *
     * Does nothing if no entry is found for the given ref.
     *
     * @param ref - The key package reference
     */
    markUsed(ref: Uint8Array | string): Promise<void>;
    /** Records validated intent before adoption, without altering private material. */
    recordConsumption(groupId: Uint8Array, ref: Uint8Array, adoptionTag?: string): Promise<void>;
    /**
     * Separate stores are not atomic: a crash may delay retirement until recovery.
     * Tagged receipts require proof of that exact Welcome adoption, not just a group id.
     */
    finalizeConsumptions(hasAdoptedGroup: (groupId: Uint8Array, adoptionTag?: string) => Promise<boolean>): Promise<void>;
    /** Clears all entries (local and tracked) from the store. */
    clear(): Promise<void>;
}
