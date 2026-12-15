/** @module @category Storage */
import type { Rumor } from "applesauce-common/helpers/gift-wrap";
import type { IAsyncEventDatabase } from "applesauce-core/event-store";
import type { Filter } from "applesauce-core/helpers/filter";
import type { Observable } from "rxjs";
import type { MarmotGroupDatabase, MessageRow } from "./types.js";
/** The message row of a rumor. */
export declare function messageRow(rumor: Rumor): MessageRow;
/** The rumor stored in a message row. */
export declare function rumorOfRow(row: MessageRow): Rumor;
export declare function rumorDeadline(rumor: Rumor): string | undefined;
/** An applesauce database with connection-local, post-commit rumor notifications. */
export interface ObservableRumorDatabase extends IAsyncEventDatabase<Rumor> {
    readonly inserted$: Observable<Rumor>;
    readonly removed$: Observable<Rumor>;
}
/**
 * Exposes a group database's `messages` table as an applesauce
 * `IAsyncEventDatabase<Rumor>`, for `AsyncRumorStore` and applesauce models.
 *
 * The group session writes message rows inside its own transactions; `add`
 * here only inserts rumors the table does not already hold, and `remove`
 * reports success once the rumor is absent.
 */
export declare class RumorDatabase implements ObservableRumorDatabase {
    #private;
    readonly database: MarmotGroupDatabase;
    readonly inserted$: Observable<Rumor>;
    readonly removed$: Observable<Rumor>;
    constructor(database: MarmotGroupDatabase);
    hasEvent(id: string): Promise<boolean>;
    getEvent(id: string): Promise<Rumor | undefined>;
    hasReplaceable(kind: number, pubkey: string, identifier?: string): Promise<boolean>;
    getReplaceable(kind: number, pubkey: string, identifier?: string): Promise<Rumor | undefined>;
    getReplaceableHistory(kind: number, pubkey: string, identifier?: string): Promise<Rumor[] | undefined>;
    getByFilters(filters: Filter | Filter[]): Promise<Rumor[]>;
    getTimeline(filters: Filter | Filter[]): Promise<Rumor[]>;
    add(rumor: Rumor): Promise<Rumor>;
    remove(rumor: string | Rumor): Promise<boolean>;
    removeByFilters(filters: Filter | Filter[]): Promise<number>;
}
