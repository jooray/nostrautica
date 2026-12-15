import type { NostrEvent } from "applesauce-core/helpers/event";
import type { BackfillRow, DeliveryRow, DisbandCandidateRow, DisbandConvergenceRecord, DisbandRequestRecord, DisbandTombstoneRecord, EffectRow, HistoryNodeRow, OwnCommitStampRecord, PublicationRow, RemovalRecord, WrapperRow } from "../../client/storage/database/types.js";
/** Parses a UTF-8 JSON record. */
export declare function parseJsonRecord(bytes: Uint8Array, what: string): any;
/** v0.9 store keys of one group (`gid` is the lowercase hex MLS group id). */
export declare const legacyKeys: {
    disbandRequest: (gid: string) => string;
    disbandConvergence: (gid: string) => string;
    disbandTerminal: (gid: string) => string;
    disbandIntent: (gid: string) => string;
    disbandRegistryState: (gid: string) => string;
    removal: (gid: string) => string;
    removed: (gid: string) => string;
    delivered: (gid: string) => string;
    wrapperPrefix: (gid: string) => string;
    effectPrefix: (gid: string) => string;
    backfillCursorPrefix: (gid: string) => string;
    backfillProgressPrefix: (gid: string) => string;
    publication: (gid: string) => string;
    treeMeta: (gid: string) => string;
    treeEdge: (gid: string, tag: string) => string;
    treeState: (gid: string, tag: string) => string;
    treeCommit: (gid: string, tag: string) => string;
};
/** `<gid>/disband/request` → `GroupRecord.disbandRequest`. */
export declare function decodeDisbandRequest(bytes: Uint8Array): DisbandRequestRecord;
/** `<gid>/disband/convergence` → the pass record plus its candidate rows. */
export declare function decodeDisbandConvergence(bytes: Uint8Array): {
    pass: DisbandConvergenceRecord;
    candidates: DisbandCandidateRow[];
};
/** `<gid>/disband/terminal` → `GroupRecord.disbandTombstone`. */
export declare function decodeDisbandTombstone(bytes: Uint8Array, gid: string): DisbandTombstoneRecord;
/** `<gid>/disband/intent/v1` → tombstone plus scrubbed registry state. */
export declare function decodeDisbandIntent(bytes: Uint8Array, gid: string): {
    tombstone: DisbandTombstoneRecord;
    registryState: Uint8Array;
};
/** `<gid>/removal-attribution/v1` → `GroupRecord.removal` (format unchanged). */
export declare function decodeRemoval(bytes: Uint8Array, gid: string): RemovalRecord;
/** The decoded meta record of a v0.9 history tree. */
export interface LegacyTreeMeta {
    rootTag: string;
    /** Retained members (meta v2); `undefined` means every stored edge (meta v1). */
    members?: string[];
    /** Pending snapshot rewrites that take precedence over `state/` keys (meta v2). */
    projections: Record<string, string>;
}
/** Decodes `<gid>/meta` (v1: root tag; v2: JSON retention checkpoint). */
export declare function decodeTreeMeta(bytes: Uint8Array): LegacyTreeMeta | undefined;
/** Decodes `<gid>/edge/<tag>` into a v0.10 history node row. */
export declare function decodeTreeEdge(tag: string, bytes: Uint8Array): HistoryNodeRow;
/** Splits a v0.9 commit record (bare MLS bytes or an OCST record). */
export declare function decodeTreeCommit(bytes: Uint8Array): {
    commit: Uint8Array;
    ownCommitStamp?: OwnCommitStampRecord;
};
/**
 * Decodes `<gid>/ingest/wrapper/v1/<id>`. Returns `undefined` for records that
 * never reached a terminal outcome (v2/v3 `prepared`, v3 `applied`): v0.9
 * would have reprocessed those wrappers too. Records without an epoch
 * (v1–v3) take `fallbackEpoch`, the group's current epoch, so they are kept
 * until retention passes it.
 */
export declare function decodeWrapper(id: string, bytes: Uint8Array, fallbackEpoch: number): WrapperRow | undefined;
/**
 * Decodes `<gid>/ingest/effect/v1/<digest>`. A v1 `active` verdict recorded
 * nothing to replay and is dropped; a v1 `withdrawn` verdict becomes an
 * observed withdrawal (its fork epoch was never recorded, so `0` stands in;
 * observed rows never use it).
 */
export declare function decodeEffect(digest: string, bytes: Uint8Array): EffectRow | undefined;
/** v0.9 keyed backfill records by the SHA-256 of the normalized relay URL. */
export declare function legacyRelayHash(relay: string): string;
/** Decodes a backfill cursor: `0x01 || uint32be(created_at)`. */
export declare function decodeBackfillCursor(bytes: Uint8Array): number;
/** Decodes backfill progress: `0x01 || uint32be(from) || uint32be(to)`. */
export declare function decodeBackfillProgress(bytes: Uint8Array): NonNullable<BackfillRow["progress"]>;
/** One delivered payload as v0.9 encoded it (bytes as hex). */
export interface LegacyDelivery {
    epoch: number;
    stateTag: string;
    envelope: NostrEvent;
    transportId: string;
    rumorId: string;
    message: string;
    payload: string;
    commitDigest?: string;
}
/**
 * Decodes `<gid>/delivered-payloads/v1` into delivery rows carrying
 * re-adoption evidence, plus the payloads still awaiting retraction.
 */
export declare function decodeDelivered(bytes: Uint8Array): {
    deliveries: DeliveryRow[];
    pendingRetractions: LegacyDelivery[];
};
/** Decodes `<gid>/pending-publication/v1` into the v0.10 publication row. */
export declare function decodePublication(bytes: Uint8Array): PublicationRow;
