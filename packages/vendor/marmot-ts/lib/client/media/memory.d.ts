/** @module @category Client - Media Cache */
import type { MediaCacheBackend, MediaCacheEntry } from "./media-cache.js";
/** Options of {@link memoryMediaCache}. */
export interface MemoryMediaCacheOptions {
    /** Total attachment bytes kept, default 64 MiB. `Infinity` disables the limit. */
    maxBytes?: number;
    /** Attachment entries kept, default unlimited. */
    maxEntries?: number;
    /** Largest single body stored, default `maxBytes`; larger puts reject. */
    maxEntryBytes?: number;
    /**
     * Chooses which attachments to drop when a put leaves the cache over a
     * limit. Receives the evictable entries (attachments not pinned by a live
     * object URL, excluding the body just stored), oldest access first, and by
     * how much the cache is over. Limits count stored bytes, which exceed the
     * entries' plaintext `size` when the cache is wrapped (for example by
     * `encryptedMediaCache`, 16 bytes per 64 KiB plus 25). Whatever it leaves over the limit is evicted
     * least-recently-used. Default: least-recently-used.
     */
    evict?: (entries: MediaCacheEntry[], over: {
        bytes: number;
        entries: number;
    }) => MediaCacheEntry[];
}
/**
 * An in-memory media cache, the client default. Attachments are bounded by
 * `maxBytes` (64 MiB) and `maxEntries` and evicted least-recently-used, or by
 * a custom `evict` policy; group images (at most one per group) are not
 * counted. Bodies pinned by a live object URL are not evicted until
 * released. Deleted and evicted bodies are overwritten with zeros.
 */
export declare function memoryMediaCache(options?: MemoryMediaCacheOptions): MediaCacheBackend;
