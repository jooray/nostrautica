import type { MediaCacheBackend } from "./media-cache.js";
/** Options of {@link encryptedMediaCache}. */
export interface EncryptedMediaCacheOptions {
    /**
     * 32-byte app key for new writes: 32 random bytes kept in a keystore, or
     * {@link mediaCacheKeyFromPassphrase}.
     */
    key: Uint8Array;
    /** Older keys still accepted for reads (key rotation). */
    previousKeys?: Uint8Array[];
}
/**
 * Seals a plaintext into an age STREAM payload under `payloadKey`.
 *
 * @internal Exported for format tests.
 */
export declare function sealMediaCachePayload(payloadKey: Uint8Array, plaintext: Uint8Array): Uint8Array;
/**
 * Seals a body for the entry `(groupId, hash)`.
 *
 * @internal Exported for tests; `fileId` is random unless given.
 */
export declare function sealMediaCacheBody(appKey: Uint8Array, groupId: string, hash: string, plaintext: Uint8Array, fileId?: Uint8Array): Uint8Array;
/**
 * Opens an age STREAM payload under `payloadKey`; undefined when its length
 * is invalid or any segment fails authentication.
 *
 * @internal Exported for format tests.
 */
export declare function openMediaCachePayload(payloadKey: Uint8Array, payload: Uint8Array): Uint8Array | undefined;
/**
 * Opens a blob of the entry `(groupId, hash)` with the first key that
 * authenticates its first segment; undefined for a wrong key, a foreign,
 * tampered or truncated blob.
 *
 * @internal Exported for tests.
 */
export declare function openMediaCacheBody(appKeys: readonly Uint8Array[], groupId: string, hash: string, blob: Uint8Array): Uint8Array | undefined;
/**
 * Wraps a media cache backend so bodies are encrypted at rest: segmented
 * ChaCha20-Poly1305 in the MDK `media-store` format (see the module docs),
 * keyed per body from `key`, the entry's `(groupId, hash)` and a random file
 * id. Metadata (hashes, kind, plaintext size, times) stays readable and
 * content-free.
 *
 * Reads authenticate every segment; a wrong key or a foreign, tampered,
 * truncated or moved body reads as a miss (and `client.media` downloads it
 * again while its message is stored). The wrapper never deletes on a read
 * error. Streams decrypt segment by segment; their first segment is
 * authenticated before the stream is returned and a later failing segment
 * errors the stream.
 *
 * Rotation: pass the new key as `key` and old ones in `previousKeys`. Old
 * bodies stay readable until they are deleted with their messages or the
 * cache is cleared; nothing is re-encrypted. Losing every key loses only
 * cache contents. Metadata is not authenticated and every key in
 * `previousKeys` can still write a body that reads back as valid, so drop a
 * compromised key (and clear the cache) instead of keeping it for reads.
 *
 * The wrapper keeps copies of the keys and wipes them on `close()`, after
 * which reads and writes reject. A stream the caller abandons without
 * cancelling keeps its segment key until it is garbage collected.
 */
export declare function encryptedMediaCache(inner: MediaCacheBackend, options: EncryptedMediaCacheOptions): MediaCacheBackend;
/**
 * Derives a 32-byte media cache key from a passphrase with scrypt (`N = 2^17`,
 * `r = 8`, `p = 1`; about 128 MiB and half a second). The passphrase is
 * NFKC-normalized and UTF-8 encoded. Generate `salt` once with
 * `crypto.getRandomValues(new Uint8Array(16))` and store it next to the
 * cache; it is not secret.
 */
export declare function mediaCacheKeyFromPassphrase(passphrase: string, salt: Uint8Array): Promise<Uint8Array>;
