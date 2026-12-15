/** @module @category Engine */
export type DisbandFailureReason = "NoLongerMember" | "NoLongerAdmin";
export type DisbandRequest = {
    status: "pending";
    requestedAtMs: number;
    lastPreparedEpoch: number | null;
} | {
    status: "failed";
    reason: DisbandFailureReason;
    requestedAtMs: number;
    lastPreparedEpoch: null;
};
export interface StoredDisbandConvergence {
    readonly generation: number;
    readonly baseEpoch: number;
    readonly openedAtWallMs: number;
    readonly deadlineWallMs: number;
    readonly lastRelevantInputWallMs: number;
    readonly candidates: readonly {
        /** Disband commit digest (hex). */
        readonly commitDigest: string;
        readonly actorPubkey: string;
        readonly sourceEpoch: number;
        readonly parentTag: string;
        readonly childTag: string;
        /** The disband commit (encoded MLS message). */
        readonly commitMessage: Uint8Array;
        /** The state the commit produced (serialized `ClientState`). */
        readonly resultingState: Uint8Array;
    }[];
}
/** Durable disband records the engine owns, supplied by the client layer. */
export interface DisbandRecordStore {
    load(): Promise<{
        request?: DisbandRequest;
        convergence?: StoredDisbandConvergence;
    }>;
    /** Replaces the request; `null` deletes it. */
    saveRequest(request: DisbandRequest | null): Promise<void>;
    /** Replaces the convergence evidence; `null` deletes it. */
    saveConvergence(convergence: StoredDisbandConvergence | null): Promise<void>;
}
/** Validates loaded disband convergence evidence; throws when malformed. */
export declare function validateDisbandConvergence(value: unknown): StoredDisbandConvergence;
/** Validates a loaded disband request; throws when malformed. */
export declare function validateDisbandRequest(value: unknown): DisbandRequest;
