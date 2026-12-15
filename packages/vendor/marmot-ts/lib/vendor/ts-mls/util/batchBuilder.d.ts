export type BatchBuilder<T> = {
    currentBatch: T[];
    batches: T[][];
    batchSize: number;
};
export declare function initBatchBuilder<T>(batchSize: number): BatchBuilder<T>;
export declare function addBatchBuilder<T>(b: BatchBuilder<T>, t: T): void;
export declare function finalizeBatchBuilder<T>(b: BatchBuilder<T>): T[][];
