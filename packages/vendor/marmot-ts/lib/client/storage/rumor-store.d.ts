import { AsyncRumorStore, EventMemory } from "applesauce-core/event-store";
import type { Rumor } from "applesauce-common/helpers/gift-wrap";
import type { Filter } from "applesauce-core/helpers/filter";
import type { AddressPointer, AddressPointerWithoutD } from "applesauce-core/helpers/pointers";
import type { MarmotGroupDatabase } from "./database/types.js";
/** Applies to inherited applesauce paths too, including async timeline hydration. */
declare class RumorMemory extends EventMemory<Rumor> {
    #private;
    changeDeadline(id: string, expiresAt: string | undefined): void;
    beginProjection(rumor: Rumor): Rumor;
    deadline(rumor: Rumor): string | undefined;
    visible(rumor: Rumor): boolean;
    add(rumor: Rumor): Rumor;
    dispose(): void;
}
/**
 * An applesauce rumor store observing externally committed Marmot transactions.
 * Protocol ingestion owns retention: reading a rumor never schedules its deletion.
 */
export declare class MarmotRumorStore extends AsyncRumorStore {
    #private;
    memory: RumorMemory;
    constructor(database: MarmotGroupDatabase);
    getEvent(pointer: Parameters<AsyncRumorStore["getEvent"]>[0]): Promise<Rumor | undefined>;
    hasEvent(pointer: Parameters<AsyncRumorStore["hasEvent"]>[0]): Promise<boolean>;
    getReplaceable(kind: number, pubkey: string, identifier?: string): Promise<Rumor | undefined>;
    hasReplaceable(kind: number, pubkey: string, identifier?: string): Promise<boolean>;
    getReplaceableHistory(kind: number, pubkey: string, identifier?: string): Promise<Rumor[] | undefined>;
    add(rumor: Rumor, fromRelay?: string): Promise<Rumor | null>;
    update(rumor: Rumor): Promise<void>;
    timeline(...args: Parameters<AsyncRumorStore["timeline"]>): import("rxjs").Observable<Rumor[]>;
    getTimeline(filters: Filter | Filter[]): Promise<Rumor[]>;
    getByFilters(filters: Filter | Filter[]): Promise<Rumor[]>;
    event(pointer: Parameters<AsyncRumorStore["event"]>[0]): import("rxjs").Observable<Rumor | undefined>;
    replaceable(pointer: AddressPointer | AddressPointerWithoutD): ReturnType<AsyncRumorStore["replaceable"]>;
    replaceable(kind: number, pubkey: string, identifier?: string): ReturnType<AsyncRumorStore["replaceable"]>;
    remove(rumor: string | Rumor): Promise<boolean>;
    removeByFilters(filters: Filter | Filter[]): Promise<number>;
    dispose(): void;
}
export {};
