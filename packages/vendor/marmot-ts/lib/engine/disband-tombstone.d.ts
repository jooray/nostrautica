/** Whether the authenticated terminal notification still needs delivery. */
export type DisbandNotificationState = "pending" | "delivered";
/** Authenticated, read-only evidence retained after live MLS state is erased. */
export interface DisbandTombstone {
    readonly groupId: Uint8Array;
    readonly selectedEpoch: number;
    readonly commitDigest: Uint8Array;
    readonly actorPubkey: string;
    readonly notificationState: DisbandNotificationState;
}
/**
 * The persisted form of a {@link DisbandTombstone}. The group id is implicit:
 * the record lives in the group's own storage.
 */
export interface StoredDisbandTombstone {
    readonly selectedEpoch: number;
    /** Disband commit digest (hex). */
    readonly commitDigest: string;
    readonly actorPubkey: string;
    readonly notificationState: DisbandNotificationState;
}
/**
 * First durable terminal authority: the tombstone plus the non-secret repair
 * projection (a scrubbed serialized `ClientState`), persisted together.
 */
export interface DisbandTerminalIntent {
    readonly tombstone: DisbandTombstone;
    readonly registryState: Uint8Array;
}
/** The persisted form of a tombstone; throws when the tombstone is invalid. */
export declare function toStoredDisbandTombstone(tombstone: DisbandTombstone): StoredDisbandTombstone;
/** Validates a persisted tombstone of the group `groupId`; throws when malformed. */
export declare function fromStoredDisbandTombstone(value: unknown, groupId: Uint8Array): DisbandTombstone;
