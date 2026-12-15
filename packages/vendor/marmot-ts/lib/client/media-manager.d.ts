import { type MediaAttachment, type MediaAttachmentRejectionKind } from "../core/media.js";
import type { GroupsManager } from "./groups-manager.js";
import type { EncryptMediaMetadata } from "./group/group-media-service.js";
import { type MediaBlobTransport, type MediaTransferOptions } from "./group/media-transfer.js";
import type { GroupPublishResult } from "./session/group-effects.js";
import type { MediaCacheBackend, MediaCacheEntry, MediaCacheKind } from "./media/media-cache.js";
import { type MediaObjectUrl } from "./media/object-urls.js";
/** Transfer limits a caller may override; the transport is the manager's. */
export type MediaOperationOptions = Omit<MediaTransferOptions, "transport">;
/** One file for {@link MediaManager.send}. */
export type MediaSendFile = EncryptMediaMetadata & {
    /** File contents. A `Blob`'s `type` is used when `type` is omitted. */
    data: Blob | Uint8Array;
};
/** Result of {@link MediaManager.send}. */
export type MediaSendResult = {
    /** Rumor id of the sent kind-9 message. */
    messageId: string;
    /** The sent attachments, in order, with every locator that was uploaded. */
    attachments: MediaAttachment[];
    /** Publish results of the MLS application message. */
    results: GroupPublishResult[];
};
/** How a listed attachment can be used. */
export type GroupMediaOutcome = 
/** Valid reference whose key is retained: download can be tried. */
"ok"
/** The `imeta` tag is malformed or not encrypted-media-v2. */
 | "invalid"
/**
 * The group holds no key for it: the message was stored before keys were
 * kept and its state has since been pruned.
 */
 | "key-unavailable";
/** One attachment of one message, as listed by {@link MediaManager.list}. */
export type GroupMediaItem = {
    messageId: string;
    /** Position among the message's `imeta` tags; with `messageId`, its address. */
    attachmentIndex: number;
    /** Kind of the carrying message (chat, reaction, comment, …). */
    kind: number;
    /** Author pubkey. */
    sender: string;
    /** Rumor `created_at` (Unix seconds). */
    createdAt: number;
    /** The carrying message's text, possibly empty. */
    caption: string;
    outcome: GroupMediaOutcome;
    /** Whether the media cache holds the attachment's body. */
    cached: boolean;
    /** Cached plaintext bytes, when cached. */
    size?: number;
    /** Present for valid references. */
    filename?: string;
    mediaType?: string;
    plaintextSha256?: string;
    ciphertextSha256?: string;
    dim?: string;
    /** Present for invalid references. */
    rejection?: MediaAttachmentRejectionKind;
};
/** A cached or downloaded attachment, as returned by {@link MediaManager.get}. */
export type MediaDownloadResult = {
    messageId: string;
    attachmentIndex: number;
    attachment: MediaAttachment;
    /** Verified plaintext; the caller's own copy. */
    data: Uint8Array;
    size: number;
};
/** Result of {@link MediaManager.download}: where the bytes came from. */
export type MediaDownloadSourceResult = MediaDownloadResult & {
    source: "cache" | "network";
};
/** Cache usage reported by {@link MediaManager.usage}. */
export type MediaCacheUsage = {
    entries: number;
    bytes: number;
    byKind: Record<MediaCacheKind, {
        entries: number;
        bytes: number;
    }>;
};
/** Eviction policy of {@link MediaManager.evict}. */
export type MediaEvictPolicy = {
    /** Evict least-recently-used attachments until at most this many bytes remain. */
    maxBytes?: number;
    /** Evict attachments not read within this many milliseconds. */
    olderThan?: number;
    /** Choose further attachments to evict. */
    select?: (entries: MediaCacheEntry[]) => MediaCacheEntry[];
};
/** Thrown by {@link MediaManager.download} when an attachment cannot be read. */
export declare class MediaUnavailableError extends Error {
    readonly reason: "not-found" | "invalid" | "key-unavailable";
    constructor(reason: "not-found" | "invalid" | "key-unavailable", message: string);
}
/**
 * Encrypted-media operations for the client's groups, bound to one blob
 * transport (by default Blossom, authorized by the client's signer) and one
 * media cache. Attachments are addressed by message id and attachment index.
 *
 * Downloaded and sent media is kept in the cache (`mediaCache`, in memory by
 * default) for as long as its message is stored: when a message expires, is
 * deleted or its group is left, its cached media is deleted too. Nothing is
 * downloaded automatically.
 */
export declare class MediaManager {
    #private;
    /** The blob transport every operation uses. */
    readonly transport: MediaBlobTransport;
    /** Where decrypted media is cached. */
    readonly cache: MediaCacheBackend;
    constructor(options: {
        groups: GroupsManager;
        transport: MediaBlobTransport;
    });
    /** Whether {@link objectUrl} works in this runtime. */
    get objectUrlsSupported(): boolean;
    /** Detaches from groups and revokes every object URL. Idempotent. */
    dispose(): void;
    /**
     * Encrypts and uploads every file to each of the group's media endpoints,
     * then sends one kind-9 message carrying them in order. Throws
     * `StaleMediaPreparationError` if the group changed during upload; call
     * again to re-encrypt. The sent files are cached unless `cache` is false.
     */
    send(groupId: Uint8Array | string, files: readonly MediaSendFile[], options?: MediaOperationOptions & {
        caption?: string;
        /** Extra rumor tags (not `imeta`). */
        tags?: string[][];
        /** Keep the sent files in the media cache; default true. */
        cache?: boolean;
    }): Promise<MediaSendResult>;
    /**
     * Lists every attachment in the group's stored messages of any kind (chat
     * messages, reactions, comments, …), newest message first and in tag order
     * within a message. Pass `kinds`, `limit`, `since` or `until` to bound
     * which messages are read.
     */
    list(groupId: Uint8Array | string, options?: {
        kinds?: number[];
        limit?: number;
        since?: number;
        until?: number;
    }): Promise<GroupMediaItem[]>;
    /**
     * Returns one attachment of a stored message of any kind: from the cache
     * when it holds a verified copy, else downloaded (trying its locators, then
     * the group's current endpoints), decrypted, verified and cached (unless
     * `cache` is false). The key comes from the media secret the group keeps
     * for as long as the message is stored. Concurrent downloads of one body
     * share a transfer. Works in removed and disbanded groups.
     *
     * Throws {@link MediaUnavailableError} when the message or attachment is
     * missing or invalid, or no key is held for it; transfer and decryption
     * errors propagate.
     */
    download(groupId: Uint8Array | string, messageId: string, attachmentIndex?: number, options?: MediaOperationOptions & {
        /** Keep the downloaded file in the media cache; default true. */
        cache?: boolean;
    }): Promise<MediaDownloadSourceResult>;
    /**
     * The cached attachment, verified against its message's plaintext hash
     * unless `verify` is false; undefined when it is not cached or its message
     * is not stored. A body that fails verification is deleted.
     */
    get(groupId: Uint8Array | string, messageId: string, attachmentIndex?: number, options?: {
        verify?: boolean;
    }): Promise<MediaDownloadResult | undefined>;
    /** The cached attachment as a verified `Blob` typed with its media type. */
    getBlob(groupId: Uint8Array | string, messageId: string, attachmentIndex?: number): Promise<Blob | undefined>;
    /**
     * The cached attachment as a stream. Not verified: the backend is trusted
     * (an encrypting backend authenticates each segment).
     */
    getStream(groupId: Uint8Array | string, messageId: string, attachmentIndex?: number): Promise<ReadableStream<Uint8Array> | undefined>;
    /**
     * A browser object URL for the cached attachment; undefined when it is not
     * cached. Every call returns its own handle for one shared URL per body;
     * release it when the view goes away. The URL is revoked when the last
     * handle is released, when the body is deleted (message removed, `delete`,
     * `clear`, `evict()`, sweep) and on `client.dispose()`. A live URL keeps the
     * memory cache from evicting the body.
     *
     * Throws where `URL.createObjectURL` is missing (see
     * {@link objectUrlsSupported}); use {@link get}, {@link getBlob} or
     * {@link getStream} there.
     */
    objectUrl(groupId: Uint8Array | string, messageId: string, attachmentIndex?: number): Promise<MediaObjectUrl | undefined>;
    /** Whether the attachment's body is cached (not verified). */
    has(groupId: Uint8Array | string, messageId: string, attachmentIndex?: number): Promise<boolean>;
    /**
     * Drops the attachment's cached body only; the message and its key stay,
     * so it can be downloaded again.
     */
    delete(groupId: Uint8Array | string, messageId: string, attachmentIndex?: number): Promise<void>;
    /** Deletes the cached media of one group, or of every group. */
    clear(groupId?: Uint8Array | string): Promise<void>;
    /** Entries and plaintext bytes cached for one group, or for all. */
    usage(groupId?: Uint8Array | string): Promise<MediaCacheUsage>;
    /**
     * Evicts cached attachments (never group images, nor bodies with a live
     * object URL): those not read within `olderThan` milliseconds, then the
     * least recently used until at most `maxBytes` remain, plus whatever
     * `select` picks. Evicted media can be downloaded again.
     */
    evict(policy: MediaEvictPolicy): Promise<{
        removed: number;
        bytes: number;
    }>;
    /**
     * Deletes cached media no stored message or current group image needs, and
     * the media of groups that were left or deleted. Runs on its own when the
     * client starts and when a group is first opened; call it to reconcile on
     * demand.
     */
    sweep(groupId?: Uint8Array | string): Promise<{
        removed: number;
    }>;
}
