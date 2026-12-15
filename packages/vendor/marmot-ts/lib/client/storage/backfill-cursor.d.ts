import type { GroupReader, MarmotGroupDatabase } from "./database/types.js";
/**
 * Events dated further than this into the future never advance the cursor
 * (seconds). A single skewed or hostile `created_at` must not push the cursor
 * past events that have not been published yet.
 */
export declare const BACKFILL_FUTURE_SKEW_SECONDS: number;
/**
 * Resumable paging progress of one relay: every event the relay held dated in
 * `[from, to]` (inclusive, whole seconds) was fetched and durably ingested by an earlier,
 * page-capped backfill. Recorded only while that relay's backfill is
 * incomplete, and removed once a backfill of the relay completes.
 */
export interface BackfillProgress {
    from: number;
    to: number;
}
/**
 * The `backfill` row key of a relay: its normalised URL, so `wss://r` and
 * `wss://r/` share a row. A URL that does not parse is keyed as given.
 */
export declare function backfillRelayKey(relay: string): string;
/**
 * Reads a relay's backfill cursor for a group. A malformed cursor, or one
 * dated implausibly far in the future, is ignored so the caller falls back to
 * a full (paged) backfill of that relay rather than skipping history.
 */
export declare function readBackfillCursor(db: Pick<GroupReader, "backfill">, relay: string, nowSeconds: number): Promise<number | undefined>;
/**
 * Reads a relay's stored paging progress for a group. Malformed progress, or
 * progress dated implausibly far in the future, is ignored (the relay is then
 * paged from its newest event as usual).
 */
export declare function readBackfillProgress(db: Pick<GroupReader, "backfill">, relay: string, nowSeconds: number): Promise<BackfillProgress | undefined>;
/** A change to one relay's backfill row: `null` removes a field, omitted keeps it. */
export interface BackfillUpdate {
    cursor?: number | null;
    progress?: BackfillProgress | null;
}
/**
 * Applies a change to a relay's backfill row in one transaction; the row is
 * deleted once it holds neither a cursor nor progress.
 */
export declare function updateBackfillRecord(db: MarmotGroupDatabase, relay: string, update: BackfillUpdate): Promise<void>;
