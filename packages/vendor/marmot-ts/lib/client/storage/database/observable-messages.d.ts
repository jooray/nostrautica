import type { Rumor } from "applesauce-common/helpers/gift-wrap";
import { Subject } from "rxjs";
import type { GroupTransaction, MarmotGroupDatabase, MessageRow } from "./types.js";
/** Shared, connection-local notifications. Transactions publish only their final changes. */
export interface MessageNotifications {
    inserted: Subject<Rumor>;
    removed: Subject<Rumor>;
    retentionChanged: Subject<Pick<MessageRow, "id" | "expiresAt">>;
    transaction<T>(operation: (tx: GroupTransaction) => Promise<T>): Promise<T>;
    database: MarmotGroupDatabase;
}
/** Wrap once so sessions and rumor adapters observe the same transaction boundary. */
export declare function observableMessages(database: MarmotGroupDatabase): MessageNotifications;
