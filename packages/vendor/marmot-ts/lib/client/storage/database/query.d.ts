/** @module @category Storage */
import type { Filter } from "applesauce-core/helpers/filter";
import type { GroupRecord, GroupRecordUpdate, HistoryNodeRow, HistoryRow, MessageRow } from "./types.js";
/** Canonical unsigned decimal integers sort by digit count, then lexically. */
export declare function compareExpiry(a: string, b: string): number;
export declare function currentUnixSecond(): string;
export declare function isExpired(row: {
    expiresAt?: string;
}): boolean;
/** Newest first, then id ascending. */
export declare function compareMessages(a: Pick<MessageRow, "createdAt" | "id">, b: Pick<MessageRow, "createdAt" | "id">): number;
/** The indexable tag keys of a message: `"<letter>:<value>"`, deduplicated. */
export declare function indexTags(tags: readonly (readonly string[])[]): string[];
/**
 * A Nostr filter normalized for planning and matching message rows. Tag
 * clauses are expressed as {@link indexTags} keys.
 */
export interface MessageFilterPlan {
    /** False when no message can match (an empty `ids`, `kinds` or `authors`, `limit: 0`, …). */
    possible: boolean;
    ids?: readonly string[];
    kinds?: readonly number[];
    authors?: readonly string[];
    /** Inclusive lower bound on `createdAt`. */
    since?: number;
    /** Inclusive upper bound on `createdAt`. */
    until?: number;
    limit?: number;
    /** Tag keys every message must carry (NIP-91 `&` clauses). */
    allTags: string[];
    /** Tag clauses (`#`); a message must carry at least one key of each. */
    anyTags: string[][];
    /** Lowercased NIP-50 search text, matched as a substring of the content. */
    search?: string;
}
/**
 * Normalizes a NIP-01 filter for message rows, with the semantics of
 * applesauce's `matchFilter`: `&` (NIP-91) values must all be present, `#`
 * values also listed under `&` are dropped from the `#` clause, and a clause
 * left empty is ignored. Only single-letter tags are indexed, so a non-empty
 * clause on any other tag name matches nothing. Unlike `matchFilter`, a
 * `since` or `until` of `0` is a bound, and `search` (NIP-50) is a
 * case-insensitive substring match on the content. Unknown keys are ignored.
 */
export declare function compileMessageFilter(filter: Filter): MessageFilterPlan;
/** Whether a message satisfies a compiled filter (ignoring `limit`). */
export declare function matchesMessage(row: MessageRow, plan: MessageFilterPlan): boolean;
/**
 * Answers a message filter over in-memory rows: matching rows, newest first
 * (then id ascending), truncated to `limit`. A reference implementation for
 * adapters that cannot index.
 */
export declare function selectMessages(rows: Iterable<MessageRow>, filter: Filter): MessageRow[];
/** The node fields of a {@link HistoryRow}, without its MLS material. */
export declare function historyNodeOf(row: HistoryRow): HistoryNodeRow;
/** Applies a {@link GroupRecordUpdate}: `null` deletes, `undefined` keeps. */
export declare function applyGroupUpdate(record: GroupRecord, update: GroupRecordUpdate): GroupRecord;
