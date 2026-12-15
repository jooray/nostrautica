import { type MediaCacheBackend } from "../../client/media/media-cache.js";
/** Options of {@link fileSystemMediaCache}. */
export interface FileSystemMediaCacheOptions {
    /** The cache directory; created (mode `0700`) on first write. */
    directory: string;
}
/** A {@link MediaCacheBackend} stored in a directory. */
export interface FileSystemMediaCache extends MediaCacheBackend {
    /**
     * Path of a body on disk, for native players that need a file. The file is
     * the stored body: plaintext unless the app encrypts it itself (an
     * `encryptedMediaCache` wrapper does not expose this). It may be deleted at
     * any time with its message.
     */
    path(groupId: string, hash: string): string;
    /**
     * Removes debris: bodies without a readable sidecar, sidecars without a
     * body and temporary files older than an hour (younger ones may belong to
     * a write in progress). `client.media.sweep()` calls it.
     */
    sweep(groupId?: string): Promise<{
        removed: number;
    }>;
}
export declare function fileSystemMediaCache(options: FileSystemMediaCacheOptions): FileSystemMediaCache;
