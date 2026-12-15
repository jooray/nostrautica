import { type MediaCacheBackend, type MediaCacheEntry, type MediaCacheKind } from "./media-cache.js";
import { ObjectUrls, type MediaObjectUrl } from "./object-urls.js";
/**
 * The client's media cache: one backend plus the object URLs handed out for
 * its bodies, shared by `client.media` and every group's image service.
 * Validates keys, verifies reads, treats failed writes as "not cached" and
 * revokes a body's object URLs whenever the body is deleted.
 *
 * @internal
 */
export declare class MediaCacheStore {
    readonly backend: MediaCacheBackend;
    readonly urls: ObjectUrls;
    constructor(backend: MediaCacheBackend);
    /**
     * The body, verified against `plaintextSha256` unless `verify` is false. A
     * body that does not match is deleted and reads as a miss; so does a
     * backend read error.
     */
    read(groupId: string, hash: string, plaintextSha256: string, verify?: boolean): Promise<Uint8Array | undefined>;
    /** The body as a stream, unverified. */
    stream(groupId: string, hash: string): Promise<ReadableStream<Uint8Array> | undefined>;
    /** Stores a verified plaintext body. Returns false when it was not stored. */
    write(groupId: string, hash: string, kind: MediaCacheKind, body: Uint8Array, plaintextSha256?: string): Promise<boolean>;
    /** Metadata of one group's entries, or every entry. */
    list(groupId?: string): Promise<MediaCacheEntry[]>;
    /** One entry's metadata. */
    entry(groupId: string, hash: string): Promise<MediaCacheEntry | undefined>;
    /** Deletes a body and revokes its object URLs. */
    delete(groupId: string, hash: string): Promise<void>;
    /** Deletes one group's bodies, or all, and revokes their object URLs. */
    clear(groupId?: string): Promise<void>;
    /** A shared object URL for a cached body; undefined when not cached. */
    objectUrl(groupId: string, hash: string, blob: () => Promise<Blob | undefined>): Promise<MediaObjectUrl | undefined>;
    /** Revokes every object URL (client disposal). */
    dispose(): void;
}
