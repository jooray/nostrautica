import type { MarmotDatabase, MessageRow } from "../../client/storage/database/types.js";
/**
 * A SQLite connection. `execute` runs one statement with positional `?`
 * parameters and returns its result rows as plain objects (an empty array for
 * statements without results). Use one connection per account, dedicated to
 * this adapter, so its transactions are not interleaved with other work.
 */
export interface SQLiteConnection {
    execute(sql: string, params?: readonly unknown[]): readonly Record<string, unknown>[] | Promise<readonly Record<string, unknown>[]>;
}
/** Options for {@link sqliteDatabase}. */
export interface SQLiteDatabaseOptions {
    /** Table name prefix; defaults to `marmot_`. Letters, digits and `_` only. */
    tablePrefix?: string;
}
/** Durable positions in the local commit order of retained group messages. */
export interface SQLiteMessageFeed {
    /** Opens at the saved position, or at the current tail for a new consumer. */
    open(groupId: string, cursor?: string): Promise<number>;
    /** Reads at most 64 committed messages after a position, oldest insertion first. */
    read(groupId: string, after: number): Promise<{
        position: number;
        message: MessageRow;
    }[]>;
    /** Records the last successfully processed position for a named consumer. */
    acknowledge(groupId: string, cursor: string, position: number): Promise<void>;
}
/** A {@link MarmotDatabase} stored in SQLite through `connection`. */
export declare function sqliteDatabase(connection: SQLiteConnection, options?: SQLiteDatabaseOptions): MarmotDatabase & {
    messageFeed: SQLiteMessageFeed;
};
