import type { MarmotGroupDatabase } from "../storage/database/types.js";
/**
 * A database capability owned by exactly one cryptographic session. Revoking
 * it fences even writes already queued in the adapter, not just new callers.
 */
export declare class SessionDatabase {
    #private;
    readonly database: MarmotGroupDatabase;
    constructor(target: MarmotGroupDatabase);
    assertOpen(): void;
    /** Track an additional asynchronous operation under this session's admission fence. */
    run<T>(operation: () => Promise<T>): Promise<T>;
    pause(): Promise<void>;
    resume(): void;
    revoke(): void;
    /** Switch a fully staged session to the atomically installed database. */
    activate(target: MarmotGroupDatabase): void;
}
