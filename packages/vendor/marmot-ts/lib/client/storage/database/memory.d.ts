import type { AccountReader, AccountTransaction, MarmotAccountDatabase, MarmotDatabase, MarmotGroupDatabase, MarmotGroupDatabases } from "./types.js";
type Tables = Record<string, Map<string, unknown>>;
/**
 * Serializes transactions and gives each one a copy-on-write view of the
 * committed tables, swapped in only when the callback succeeds.
 */
declare class MemoryStore {
    #private;
    readonly names: readonly string[];
    committed: Tables;
    closed: boolean;
    constructor(names: readonly string[]);
    static empty(names: readonly string[]): Tables;
    run<T>(fn: (tables: Tables, write: (table: string) => Map<string, unknown>) => Promise<T>): Promise<T>;
}
/** A standalone in-memory {@link MarmotGroupDatabase} (tests and demos). */
export declare function memoryGroupDatabase(): MarmotGroupDatabase;
/** In-memory {@link MarmotGroupDatabases}. Not durable. */
export declare class MemoryGroupDatabases implements MarmotGroupDatabases {
    #private;
    open(groupId: string): Promise<MarmotGroupDatabase>;
    drop(groupId: string): Promise<void>;
    /** Ids of groups that currently have a database (for tests). */
    ids(): string[];
    list(): Promise<string[]>;
}
/** In-memory {@link MarmotAccountDatabase}. Not durable. */
export declare class MemoryAccountDatabase implements MarmotAccountDatabase {
    /** @internal */
    readonly store: MemoryStore;
    readonly keyPackages: AccountReader["keyPackages"];
    readonly invites: AccountReader["invites"];
    readonly groups: AccountReader["groups"];
    readonly intents: AccountReader["intents"];
    constructor();
    transaction<T>(fn: (tx: AccountTransaction) => Promise<T>): Promise<T>;
    close(): Promise<void>;
}
/** A fresh in-memory {@link MarmotDatabase} (tests, demos, ephemeral clients). */
export declare function memoryDatabase(): MarmotDatabase & {
    account: MemoryAccountDatabase;
    groups: MemoryGroupDatabases;
};
export {};
