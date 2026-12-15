/** @module @category Storage */
import type { HistoryTreeStore, HistoryTreeWrite } from "../../../engine/history-tree-store.js";
import type { BackfillRow, DeliveryRow, EffectRow, GroupRecord, GroupRecordUpdate, GroupTransaction, MarmotGroupDatabase, MessageRow, WrapperRow } from "./types.js";
type Step = (tx: GroupTransaction) => Promise<void>;
/** Access to a group database's singleton {@link GroupRecord}. */
export interface GroupRecordStore {
    get(): Promise<GroupRecord>;
    /** Applies a partial update in one transaction (`null` deletes a field). */
    update(update: GroupRecordUpdate): Promise<void>;
}
/** {@link GroupRecordStore} over a group database; each update is one transaction. */
export declare function groupRecordStore(db: MarmotGroupDatabase): GroupRecordStore;
/** Applies a staged history-tree write inside a group transaction. */
export declare function applyTreeWrite(tx: GroupTransaction, write: HistoryTreeWrite): Promise<void>;
/** The {@link HistoryTreeStore} of one group database. */
export declare function groupTreeStore(db: MarmotGroupDatabase): HistoryTreeStore;
/**
 * Collects writes for one atomic group transaction. Values are prepared
 * before the transaction opens; {@link getGroup} sees this batch's own
 * pending record updates first.
 */
export declare class GroupBatch {
    #private;
    constructor(db: MarmotGroupDatabase);
    /** Whether the batch holds any writes. */
    get size(): number;
    /** The group record with this batch's staged updates applied. */
    getGroup(): Promise<GroupRecord>;
    /** Stages a partial group-record update (`null` deletes a field). */
    updateGroup(update: GroupRecordUpdate): void;
    /** Stages a history-tree write. */
    tree(write: HistoryTreeWrite): void;
    putWrapper(row: WrapperRow): void;
    deleteWrappersBelow(floor: number, except?: readonly string[]): void;
    putEffect(row: EffectRow): void;
    deleteEffect(digest: string): void;
    putBackfill(row: BackfillRow): void;
    putMessage(row: MessageRow): void;
    putDelivery(row: DeliveryRow): void;
    deleteDelivery(id: string): void;
    /**
     * Stages a step that runs inside the transaction after the earlier steps.
     * It may only await the transaction's methods.
     */
    then(step: Step): void;
    /** Commits every staged write atomically; a no-op when empty. */
    commit(): Promise<void>;
}
export {};
