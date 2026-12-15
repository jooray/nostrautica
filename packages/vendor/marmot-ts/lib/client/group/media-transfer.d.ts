import { type MediaAttachment } from "../../core/media.js";
import type { MarmotGroup } from "./marmot-group.js";
import type { DecryptedMedia } from "./group-media-service.js";
import type { EncryptMediaMetadata } from "./group-media-service.js";
/**
 * Injected network boundary. Implementations must honor signal and maxBytes and
 * apply their own destination/redirect policy before contacting any URL.
 */
export interface MediaBlobTransport {
    upload(request: {
        baseUrl: string;
        data: Uint8Array;
        ciphertextSha256: string;
        signal: AbortSignal;
        maxBytes: number;
    }): Promise<string>;
    fetch(request: {
        url: string;
        signal: AbortSignal;
        maxBytes: number;
    }): Promise<Uint8Array>;
}
export interface MediaTransferOptions {
    transport: MediaBlobTransport;
    /** Cancels the whole operation (every upload or download attempt). */
    signal?: AbortSignal;
    /**
     * Largest encrypted blob to upload or download, default
     * {@link MAX_MEDIA_BLOB_BYTES}. Uploads also bound the summed plaintext of
     * all attachments in one message to `maxBytes - 16`.
     */
    maxBytes?: number;
    /**
     * Deadline for each single blob transfer (one upload to one endpoint, or one
     * download from one URL). Defaults to {@link mediaTransferTimeoutMs} of the
     * transfer size: at least 15 minutes, longer for large uploads.
     */
    timeoutMs?: number;
}
/**
 * Largest encrypted media blob uploaded or downloaded by default: 512 MiB,
 * matching MDK. The plaintext limit is 16 bytes less (the AEAD tag).
 */
export declare const MAX_MEDIA_BLOB_BYTES: number;
/**
 * Default deadline for one blob transfer of `bytes` (MDK
 * `file_upload_timeout`): 15 minutes, or long enough to move the blob at
 * 256 KiB/s, whichever is longer. Downloads, whose size is unknown in
 * advance, use the 15 minute floor.
 */
export declare function mediaTransferTimeoutMs(bytes?: number): number;
/** One file to attach: its contents and the metadata bound into the key. */
export type MediaFile = {
    blob: Blob;
    metadata: EncryptMediaMetadata;
};
/**
 * Encrypt every file, upload each blob to every `blossom-v1` endpoint of the
 * group's media policy, and build one guarded kind-9 send intent. The
 * attachment lists every endpoint that accepted the blob; preparation fails
 * only when no endpoint did. No MLS mutation.
 */
export declare function prepareMediaMessage(group: MarmotGroup, files: readonly MediaFile[], options: MediaTransferOptions & {
    caption?: string;
    tags?: string[][];
}): Promise<{
    rumor: import("applesauce-core/helpers").Rumor;
    attachments: MediaAttachment[];
    intent: {
        signal?: AbortSignal;
        expectedParent: string;
        kind: "applicationMessage";
        payload: Uint8Array;
    };
}>;
/** Fetch and decrypt exactly one reference; try fallbacks after corrupt blobs too. */
export declare function downloadMediaAttachment(group: MarmotGroup, attachment: MediaAttachment, sourceParent: string, options: MediaTransferOptions): Promise<DecryptedMedia>;
/**
 * Fetches one reference from its locators, then the group's current
 * endpoints, and decrypts it with `decrypt`; a blob that fails to decrypt
 * moves on to the next URL. Works for removed and disbanded groups too, with
 * the policy of their last state; only a destroyed or unloaded group fails.
 *
 * @internal
 */
export declare function fetchMediaAttachment(group: MarmotGroup, attachment: MediaAttachment, decrypt: (data: Uint8Array) => Promise<DecryptedMedia> | DecryptedMedia, options: MediaTransferOptions): Promise<DecryptedMedia>;
/** Attachment failures are local; callers retain the original caption and tags. */
export declare function downloadMessageMedia(group: MarmotGroup, tags: string[][], sourceParent: string, options: MediaTransferOptions): Promise<({
    data: Uint8Array;
    attachment: MediaAttachment;
    status: "ready";
    error?: undefined;
} | {
    status: "unavailable";
    attachment: MediaAttachment;
    error: unknown;
})[]>;
