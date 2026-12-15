/** @module @category Client - Media Cache */
import type { ClientState } from "../../vendor/ts-mls/index.js";
import type { MarmotDatabase, MarmotGroupDatabase } from "../storage/database/types.js";
import type { MediaCacheStore } from "./store.js";
/**
 * Cache key of the group image a state selects, if it is a Blossom image: its
 * snapshot identity (a SHA-256 over the complete image metadata).
 */
export declare function groupImageCacheHash(state: ClientState): string | undefined;
/** What {@link sweepMediaCache} needs to know about a loaded group. */
export type SweepGroup = {
    database: MarmotGroupDatabase;
    state: ClientState;
};
/**
 * Reconciles the cache with the databases, deleting every body no stored
 * message or current group state needs:
 *
 * - every body of a group whose account row is missing or `left`, that is
 *   being destroyed, or whose database is gone (when the adapter lists them);
 * - attachments no `mediaSecretRefs` row references (by ciphertext hash);
 * - group images other than the image of the group's current state;
 * - entries with malformed keys are skipped, never deleted;
 * - the backend's own debris, through its optional `sweep()`.
 *
 * Reads only cache metadata and indexed reference lookups. Idempotent.
 *
 * @internal
 */
export declare function sweepMediaCache(options: {
    store: MediaCacheStore;
    database: MarmotDatabase;
    /** The loaded instance of a group, used instead of opening its database. */
    loaded: (groupId: string) => SweepGroup | undefined;
    /** Bodies being downloaded or stored right now; never deleted. */
    busy?: (groupId: string, hash: string) => boolean;
    groupId?: string;
}): Promise<{
    removed: number;
}>;
