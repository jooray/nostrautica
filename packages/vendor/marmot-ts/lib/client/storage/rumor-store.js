import { AsyncRumorStore, EventMemory, EventStore, } from "applesauce-core/event-store";
import { setCachedValue } from "applesauce-core/helpers/cache";
import { EventStoreSymbol } from "applesauce-core/helpers/event";
import { addSeenRelay } from "applesauce-core/helpers/relays";
import { map, Subscription } from "rxjs";
import { RumorDatabase, rumorDeadline } from "./database/message-database.js";
import { observableMessages } from "./database/observable-messages.js";
import { isExpired } from "./database/query.js";
/** Applies to inherited applesauce paths too, including async timeline hydration. */
class RumorMemory extends EventMemory {
    #disposed = false;
    // Only deadline changes to an existing projection go here. Readers and
    // models may still hold its pre-authentication instance after cache eviction.
    #changedDeadlines = new Map();
    changeDeadline(id, expiresAt) {
        this.#changedDeadlines.set(id, expiresAt);
        this.remove(id);
    }
    beginProjection(rumor) {
        this.#changedDeadlines.delete(rumor.id);
        return this.add(rumor);
    }
    deadline(rumor) {
        return this.#changedDeadlines.has(rumor.id)
            ? this.#changedDeadlines.get(rumor.id)
            : rumorDeadline(rumor);
    }
    visible(rumor) {
        return !isExpired({ expiresAt: this.deadline(rumor) });
    }
    add(rumor) {
        if (this.#disposed || this.deadline(rumor) !== undefined)
            return rumor;
        return super.add(rumor);
    }
    dispose() {
        this.#disposed = true;
        this.#changedDeadlines.clear();
        this.reset();
    }
}
/**
 * An applesauce rumor store observing externally committed Marmot transactions.
 * Protocol ingestion owns retention: reading a rumor never schedules its deletion.
 */
export class MarmotRumorStore extends AsyncRumorStore {
    memory = new RumorMemory();
    #changes = new Subscription();
    #visibleEvent = (rumor) => rumor && this.memory.visible(rumor) ? rumor : undefined;
    constructor(database) {
        const rumors = new RumorDatabase(database);
        super({
            database: rumors,
            keepDeleted: true,
            keepExpired: true,
            keepOldVersions: true,
        });
        this.#changes.add(observableMessages(database).retentionChanged.subscribe(({ id, expiresAt }) => {
            this.memory.changeDeadline(id, expiresAt);
        }));
        this.#changes.add(rumors.inserted$.subscribe((rumor) => {
            // A newly inserted projection supersedes an old, removed projection.
            const instance = this.memory.beginProjection(rumor);
            setCachedValue(instance, EventStoreSymbol, this);
            this.insert$.next(instance);
        }));
        this.#changes.add(rumors.removed$.subscribe((rumor) => {
            const instance = this.memory.getEvent(rumor.id) ?? rumor;
            Reflect.deleteProperty(instance, EventStoreSymbol);
            this.memory.remove(rumor.id);
            this.remove$.next(instance);
        }));
    }
    // Consult durable visibility even on cache hits.
    async getEvent(pointer) {
        if (typeof pointer !== "string" && !("id" in pointer))
            return this.getReplaceable(pointer.kind, pointer.pubkey, pointer.identifier);
        const row = await this.database.getEvent(typeof pointer === "string" ? pointer : pointer.id);
        return row && this.memory.visible(row) ? this.memory.add(row) : undefined;
    }
    async hasEvent(pointer) {
        if (typeof pointer !== "string" && !("id" in pointer))
            return this.hasReplaceable(pointer.kind, pointer.pubkey, pointer.identifier);
        return this.database.hasEvent(typeof pointer === "string" ? pointer : pointer.id);
    }
    async getReplaceable(kind, pubkey, identifier) {
        const row = await this.database.getReplaceable(kind, pubkey, identifier);
        return row && this.memory.visible(row) ? this.memory.add(row) : undefined;
    }
    hasReplaceable(kind, pubkey, identifier) {
        return this.database.hasReplaceable(kind, pubkey, identifier);
    }
    async getReplaceableHistory(kind, pubkey, identifier) {
        const rows = await this.database.getReplaceableHistory(kind, pubkey, identifier);
        const visible = rows?.filter((row) => this.memory.visible(row));
        return visible?.length
            ? visible.map((row) => this.memory.add(row))
            : undefined;
    }
    async #write(rumor, notifyUpdate, fromRelay) {
        if (this.verifyEvent && !this.verifyEvent(rumor))
            return null;
        if (fromRelay)
            addSeenRelay(rumor, fromRelay);
        // The database feed owns cache updates and notifications for every writer,
        // including this store. Never cache a write before it has committed.
        await this.database.add(rumor);
        const instance = await this.getEvent(rumor.id);
        if (instance && this.memory.visible(instance)) {
            const changed = EventStore.copySymbolsToDuplicateEvent(rumor, instance);
            if (changed || notifyUpdate)
                this.update$.next(instance);
            return instance;
        }
        return null;
    }
    add(rumor, fromRelay) {
        return this.#write(rumor, false, fromRelay);
    }
    async update(rumor) {
        await this.#write(rumor, true);
    }
    timeline(...args) {
        // Applesauce can replay a shared snapshot or flush a buffered batch
        // before the session's cleanup notification reaches the model.
        return super
            .timeline(...args)
            .pipe(map((events) => events.filter((rumor) => this.memory.visible(rumor))));
    }
    async getTimeline(filters) {
        return (await super.getTimeline(filters)).filter((rumor) => this.memory.visible(rumor));
    }
    async getByFilters(filters) {
        return (await super.getByFilters(filters)).filter((rumor) => this.memory.visible(rumor));
    }
    event(pointer) {
        return super.event(pointer).pipe(map(this.#visibleEvent));
    }
    replaceable(...args) {
        const result = args.length === 1
            ? super.replaceable(args[0])
            : super.replaceable(...args);
        return result.pipe(map(this.#visibleEvent));
    }
    remove(rumor) {
        return this.database.remove(rumor);
    }
    removeByFilters(filters) {
        return this.database.removeByFilters(filters);
    }
    dispose() {
        this.#changes.unsubscribe();
        this.memory.dispose();
        super.dispose();
    }
}
