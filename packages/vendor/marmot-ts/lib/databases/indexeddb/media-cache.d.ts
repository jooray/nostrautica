import { type MediaCacheBackend } from "../../client/media/media-cache.js";
/** Options of {@link indexedDBMediaCache}. */
export interface IndexedDBMediaCacheOptions {
    /**
     * Database name prefix; defaults to `marmot`. Use the account's
     * `indexedDBDatabase` prefix: the cache is the database
     * `<prefix>:media`.
     */
    prefix?: string;
}
/**
 * A persistent media cache in the global IndexedDB (browsers, workers), in
 * the database `<prefix>:media`. Metadata (`entries`) and bodies (`bodies`)
 * are separate stores written in one transaction, so `list()` never loads a
 * body. Nothing is evicted automatically: call `client.media.evict()`. A
 * quota error rejects the `put`, which the client treats as "not cached".
 *
 * Bodies are stored as given (plaintext unless wrapped with
 * `encryptedMediaCache`).
 */
export declare function indexedDBMediaCache(options?: IndexedDBMediaCacheOptions): MediaCacheBackend;
