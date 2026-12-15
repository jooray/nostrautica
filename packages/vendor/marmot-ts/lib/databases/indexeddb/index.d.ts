import type { MarmotDatabase } from "../../client/storage/database/types.js";
/** Options for {@link indexedDBDatabase}. */
export interface IndexedDBDatabaseOptions {
    /** Database name prefix; defaults to `marmot`. Use one prefix per account. */
    prefix?: string;
}
/** A {@link MarmotDatabase} stored in the global IndexedDB (browsers, workers). */
export declare function indexedDBDatabase(options?: IndexedDBDatabaseOptions): MarmotDatabase;
export { indexedDBMediaCache, type IndexedDBMediaCacheOptions, } from "./media-cache.js";
