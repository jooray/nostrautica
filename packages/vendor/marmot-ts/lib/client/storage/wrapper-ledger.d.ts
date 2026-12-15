import type { StateNotification } from "../../engine/state-notifications.js";
import type { GroupBatch } from "./database/group-batch.js";
import type { EffectRow, GroupTransaction, MarmotGroupDatabase, WrapperOutcome } from "./database/types.js";
export type TerminalWrapperOutcome = WrapperOutcome;
/**
 * Durable, group-scoped record of verified transport wrappers handled
 * terminally. Records are staged into the same atomic transaction as the state
 * they produced, so a durable record always means the wrapper's effect is
 * durable.
 */
export declare class TerminalWrapperLedger {
    #private;
    readonly db: MarmotGroupDatabase;
    constructor(db: MarmotGroupDatabase);
    /** Corrupt evidence is ignored; the verified wrapper remains processable. */
    get(eventId: string): Promise<TerminalWrapperOutcome | undefined>;
    /** Stages a terminal record into a caller-owned atomic batch. */
    stage(batch: GroupBatch, eventId: string, outcome: TerminalWrapperOutcome, epoch: number, created_at?: number): void;
    /** Records a terminal outcome that changes no other state (e.g. self-echo). */
    record(eventId: string, outcome: TerminalWrapperOutcome, epoch: number, created_at?: number): Promise<void>;
    /** Stages deletion of records strictly below the retention floor. */
    stageCompaction(batch: GroupBatch, floorEpoch: number, pinnedIds?: ReadonlySet<string>): void;
    /** Removes every record (terminal group cleanup). */
    clear(): Promise<void>;
}
export type PendingConvergenceEffect = {
    kind: "stateInvalidated";
    commitDigest: Uint8Array;
    forkEpoch: number;
    withdrawn: StateNotification[];
} | {
    kind: "stateRevalidated";
    commitDigest: Uint8Array;
    effectId: Uint8Array;
    notifications: StateNotification[];
};
/**
 * Durable observation verdicts for branch-selection withdrawal/re-adoption,
 * one `effects` row per commit digest. Every change is a read-modify-write
 * inside one group transaction.
 */
export declare class ConvergenceEffectLedger {
    #private;
    readonly db: MarmotGroupDatabase;
    constructor(db: MarmotGroupDatabase);
    prepareWithdrawal(digest: Uint8Array, forkEpoch: number, notifications: readonly StateNotification[]): Promise<boolean>;
    prepareAdoption(digest: Uint8Array, notifications: readonly StateNotification[]): Promise<boolean>;
    acknowledge(digest: Uint8Array, direction: EffectRow["direction"]): Promise<void>;
    pending(): Promise<PendingConvergenceEffect[]>;
    /** Stages retirement of observed effects no retained member names. */
    stageCompaction(batch: GroupBatch, digests: ReadonlySet<string>): void;
    /** A corrupt row blocks provenance release. */
    hasOpaqueDependency(): Promise<boolean>;
    /** Removes every effect (terminal group cleanup). */
    static clear(tx: GroupTransaction): Promise<void>;
}
