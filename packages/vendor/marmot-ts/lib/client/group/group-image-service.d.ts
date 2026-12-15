import type { ClientState } from "../../vendor/ts-mls/index.js";
import { type GroupImageSource, type GroupImageSnapshotIdentity } from "../../core/group-image.js";
import { type GroupImageTransport, type GroupImageTransportRequest, type GroupImageTransportResponse } from "./group-image-transport.js";
import type { GroupPublishResult } from "../session/group-effects.js";
import type { GroupBlossomImagePresent } from "../../core/components/blossom-image.js";
import { MediaCacheStore } from "../media/store.js";
export interface GroupImageProfile {
    endpoints?: readonly string[];
    resolveEndpoints?: (source: GroupImageSource, signal: AbortSignal) => Promise<readonly string[]>;
    transport?: GroupImageTransport;
    maxDownloadBytes?: number;
    maxUploadBytes?: number;
    maxDescriptorBytes?: number;
    maxDiagnosticBytes?: number;
    maxEndpointCandidates?: number;
    deadlineMs?: number;
    /** Called again for every request and before delivery; false refuses contact. */
    contactPolicy?: GroupImageContactPolicy;
}
export type GroupImageContactPolicy = (request: {
    url: string;
    method: "GET" | "PUT";
}, signal: AbortSignal) => boolean | Promise<boolean>;
export type GroupImageUnavailableReason = "no-image" | "url-selected" | "endpoint-absent" | "missing-blob" | "contact-denied" | "byte-limit" | "deadline" | "transport" | "invalid-response" | "hash-mismatch" | "aead-failure" | "cancelled" | "stale" | "closed";
export type GroupImageReadResult = {
    kind: "available";
    bytes: Uint8Array;
    mediaType: string;
    snapshotIdentity: GroupImageSnapshotIdentity;
} | {
    kind: "unavailable";
    reason: GroupImageUnavailableReason;
};
export interface GroupImageOperationOptions {
    signal?: AbortSignal;
}
export type GroupImageMutationResult = {
    kind: "published";
    publications: GroupPublishResult[];
} | {
    kind: "unavailable";
    reason: GroupImageUnavailableReason;
};
export type GroupImageReplacementResult = GroupImageMutationResult;
export type GroupImageClearResult = GroupImageMutationResult;
/** @internal Complete compatibility tuple; never weaken a caller via reuse. */
export interface EffectiveGroupImageReadProfile {
    endpoints: readonly string[];
    resolverOutcome: "configured" | "resolved";
    transport: GroupImageTransport;
    contactPolicy?: GroupImageContactPolicy;
    authorization: readonly boolean[];
    maxDownloadBytes: number;
    maxUploadBytes: number;
    maxDescriptorBytes: number;
    maxDiagnosticBytes: number;
    maxEndpointCandidates: number;
    deadlineMs: number;
    /** Provenance for future cache entries and in-flight operations. */
    compatibilityKey: string;
}
type BlossomSource = Extract<GroupImageSource, {
    kind: "blossom";
}>;
type Unavailable = Extract<GroupImageReadResult, {
    kind: "unavailable";
}>;
/** Validate a positive integer limit, falling back to a default when unset. */
export declare function groupImageLimit(value: number | undefined, fallback: number, maximum?: number): number;
/** Configured or resolved endpoints, validated, normalized and de-duplicated. */
export declare function groupImageEndpoints(profile: GroupImageProfile, source: GroupImageSource, signal: AbortSignal): Promise<string[]>;
/**
 * @internal Evaluate this caller before any cache lookup or shared admission.
 *
 * Two reads may only share a fetch or cache entry when every setting that could
 * restrict the caller (endpoints, policy decisions, limits...) is identical,
 * which is what `compatibilityKey` captures.
 */
export declare function effectiveGroupImageReadProfile(profile: GroupImageProfile, source: BlossomSource, signal: AbortSignal): Promise<EffectiveGroupImageReadProfile>;
/**
 * @internal Run `operation` within one deadline covering resolver, policy,
 * transport and body reading.
 *
 * The returned promise rejects as soon as the caller cancels or the deadline
 * passes, even if `operation` ignores its abort signal and never settles.
 */
export declare function withGroupImageBudget<T>(profile: GroupImageProfile, options: GroupImageOperationOptions, operation: (signal: AbortSignal) => Promise<T>): Promise<T>;
/**
 * Send one checked request to an image server.
 *
 * Validates the request and profile, asks the contact policy, runs the
 * transport within the profile deadline (which also covers custom transports
 * that do not settle after abort) and bounds the response size.
 */
export declare function requestGroupImage(profile: GroupImageProfile, request: Omit<GroupImageTransportRequest, "signal" | "deadlineMs">, options?: GroupImageOperationOptions): Promise<GroupImageTransportResponse>;
/** Map any thrown error to an `unavailable` result. */
export declare function groupImageUnavailable(error: unknown): Unavailable;
/**
 * Canonical source projection and verified image retrieval. The current
 * image's plaintext is kept in the client's media cache (`client.media`):
 * only the image the current group state selects is kept, and a superseded
 * image is deleted as soon as the state changes.
 *
 * Every plaintext buffer the service owns is tracked in `plaintext` so that it
 * can be zeroed when it is no longer needed or when the group closes.
 */
export declare class GroupImageService {
    private readonly options;
    /** Shared fetches keyed by `<snapshot identity>:<compatibility key>`. */
    private readonly inFlight;
    /** Every owned plaintext buffer that must be wiped on close. */
    private readonly plaintext;
    private readonly lifetime;
    private readonly maxActiveReads;
    private readonly cache;
    constructor(options: {
        getState: () => ClientState;
        isClosed: () => boolean;
        /**
         * The client's media cache, shared with `client.media`. Defaults to a
         * private in-memory cache.
         *
         * @internal
         */
        cache?: MediaCacheStore;
        /** Concurrent physical reads, default four. */
        maxActiveReads?: number;
    });
    /** The group's cache namespace. */
    private get groupId();
    /** Image lifetime, also used by manager-owned uploads and identity reads. */
    get closedSignal(): AbortSignal;
    /** The image source selected by the current group state. */
    source(): GroupImageSource;
    /** Release owned image work and plaintext on group teardown. Idempotent. */
    close(): void;
    /**
     * @internal Deletes every cached image of the group other than the one the
     * current state selects (none when the image is cleared or a URL avatar is
     * selected). Called on every state change.
     */
    pruneSuperseded(): Promise<number>;
    /**
     * @internal Caches the plaintext of an image this client uploaded, if it is
     * the current image.
     */
    storeUploaded(bytes: Uint8Array, metadata: GroupBlossomImagePresent): Promise<void>;
    /**
     * Puts the current image's verified plaintext in the cache, and deletes it
     * again if the image was superseded meanwhile.
     */
    private store;
    /** The current image from the cache, verified, or undefined. */
    private readCached;
    /**
     * Read, decrypt and verify the current group image.
     *
     * Never throws: every failure is reported as an `unavailable` result.
     */
    read(profile: GroupImageProfile, options?: GroupImageOperationOptions): Promise<GroupImageReadResult>;
    /** The body of `read()` that runs inside the time budget. */
    private readWithin;
    /** Return the in-flight fetch for `key`, starting one if needed. */
    private joinFetch;
    /**
     * Register a waiter on a shared fetch. Returns an idempotent `leave()`,
     * also triggered by `signal`. The last waiter to leave aborts the fetch
     * and wipes its plaintext.
     */
    private addWaiter;
    /** Download, decrypt and verify the image from the first authorized endpoint. */
    private fetch;
    /**
     * Hand a verified image (cached or freshly fetched) to one caller.
     *
     * The caller's profile is re-evaluated, even when another waiter performed
     * the request, so reuse can never bypass this caller's policy or limits.
     */
    private deliver;
    /** Zero an owned plaintext buffer and stop tracking it. */
    private wipe;
    /** Also closes the service if the owning group has closed. */
    private isClosed;
    /** Whether `source` is still the current image. */
    private isCurrentSource;
    /** Throw unless the service is open and `source` is still the current image. */
    private assertCurrent;
}
export {};
