import { applyGroupUpdate } from "./query.js";
/** {@link GroupRecordStore} over a group database; each update is one transaction. */
export function groupRecordStore(db) {
    return {
        get: () => db.group(),
        update: (update) => db.transaction((tx) => tx.updateGroup(update)),
    };
}
/** Applies a staged history-tree write inside a group transaction. */
export async function applyTreeWrite(tx, write) {
    for (const tag of write.deletes)
        await tx.history.delete(tag);
    for (const row of write.rows.values())
        await tx.history.put(row);
    if (write.root !== undefined)
        await tx.updateGroup({ historyRoot: write.root });
}
/** The {@link HistoryTreeStore} of one group database. */
export function groupTreeStore(db) {
    return {
        root: async () => (await db.group()).historyRoot,
        nodes: () => db.history.nodes(),
        row: (tag) => db.history.get(tag),
        commit: (write) => db.transaction((tx) => applyTreeWrite(tx, write)),
    };
}
/**
 * Collects writes for one atomic group transaction. Values are prepared
 * before the transaction opens; {@link getGroup} sees this batch's own
 * pending record updates first.
 */
export class GroupBatch {
    #db;
    #update = {};
    #steps = [];
    constructor(db) {
        this.#db = db;
    }
    /** Whether the batch holds any writes. */
    get size() {
        return Object.keys(this.#update).length + this.#steps.length;
    }
    /** The group record with this batch's staged updates applied. */
    async getGroup() {
        return applyGroupUpdate(await this.#db.group(), this.#update);
    }
    /** Stages a partial group-record update (`null` deletes a field). */
    updateGroup(update) {
        const next = { ...this.#update };
        for (const [key, value] of Object.entries(update))
            if (value !== undefined)
                next[key] = value;
        this.#update = next;
    }
    /** Stages a history-tree write. */
    tree(write) {
        if (write.root !== undefined)
            this.updateGroup({ historyRoot: write.root });
        if (write.rows.size || write.deletes.size)
            this.#steps.push((tx) => applyTreeWrite(tx, { ...write, root: undefined }));
    }
    putWrapper(row) {
        this.#steps.push((tx) => tx.wrappers.put(row));
    }
    deleteWrappersBelow(floor, except = []) {
        this.#steps.push((tx) => tx.wrappers.deleteBelow(floor, except));
    }
    putEffect(row) {
        this.#steps.push((tx) => tx.effects.put(row));
    }
    deleteEffect(digest) {
        this.#steps.push((tx) => tx.effects.delete(digest));
    }
    putBackfill(row) {
        this.#steps.push((tx) => tx.backfill.put(row));
    }
    putMessage(row) {
        this.#steps.push((tx) => tx.messages.put(row));
    }
    putDelivery(row) {
        this.#steps.push((tx) => tx.deliveries.put(row));
    }
    deleteDelivery(id) {
        this.#steps.push((tx) => tx.deliveries.delete(id));
    }
    /**
     * Stages a step that runs inside the transaction after the earlier steps.
     * It may only await the transaction's methods.
     */
    then(step) {
        this.#steps.push(step);
    }
    /** Commits every staged write atomically; a no-op when empty. */
    async commit() {
        if (!this.size)
            return;
        const update = this.#update;
        const steps = this.#steps;
        await this.#db.transaction(async (tx) => {
            if (Object.keys(update).length)
                await tx.updateGroup(update);
            for (const step of steps)
                await step(tx);
        });
        // Keep writes staged after a failed commit; drop only what committed.
        if (this.#update === update)
            this.#update = {};
        this.#steps = this.#steps.slice(steps.length);
    }
}
