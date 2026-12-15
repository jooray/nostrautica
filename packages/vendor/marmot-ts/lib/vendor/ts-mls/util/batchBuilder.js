export function initBatchBuilder(batchSize) {
    const currentBatch = new Array();
    const batches = new Array();
    return { currentBatch, batches, batchSize };
}
export function addBatchBuilder(b, t) {
    b.currentBatch.push(t);
    if (b.currentBatch.length == b.batchSize) {
        b.batches.push(b.currentBatch);
        b.currentBatch = new Array();
    }
}
export function finalizeBatchBuilder(b) {
    if (b.currentBatch.length > 0) {
        b.batches.push(b.currentBatch);
    }
    return b.batches;
}
