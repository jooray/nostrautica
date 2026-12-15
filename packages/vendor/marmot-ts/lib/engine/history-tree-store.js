/** @module @category Engine */
/** An empty {@link HistoryTreeWrite}. */
export function emptyTreeWrite() {
    return { rows: new Map(), deletes: new Set() };
}
/** Whether a staged write changes anything. */
export function isEmptyTreeWrite(write) {
    return write.root === undefined && !write.rows.size && !write.deletes.size;
}
