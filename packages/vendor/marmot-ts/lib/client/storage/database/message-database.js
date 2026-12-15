import { getReplaceableIdentifier, isAddressableKind, } from "applesauce-core/helpers/event";
import { observableMessages } from "./observable-messages.js";
import { isExpired } from "./query.js";
import { deleteMessageRow } from "../media-secrets.js";
/** The message row of a rumor. */
export function messageRow(rumor) {
    return {
        id: rumor.id,
        kind: rumor.kind,
        pubkey: rumor.pubkey,
        createdAt: rumor.created_at,
        content: rumor.content,
        tags: rumor.tags.map((tag) => [...tag]),
    };
}
/** The rumor stored in a message row. */
export function rumorOfRow(row) {
    const rumor = {
        id: row.id,
        kind: row.kind,
        pubkey: row.pubkey,
        created_at: row.createdAt,
        content: row.content,
        tags: row.tags,
    };
    if (row.expiresAt !== undefined)
        deadlines.set(rumor, row.expiresAt);
    return rumor;
}
// Retention metadata belongs to the authenticated projection, not the rumor
// or its Nostr tags. Keep it out of serialization and do not retain the body.
const deadlines = new WeakMap();
export function rumorDeadline(rumor) {
    return deadlines.get(rumor);
}
/**
 * Exposes a group database's `messages` table as an applesauce
 * `IAsyncEventDatabase<Rumor>`, for `AsyncRumorStore` and applesauce models.
 *
 * The group session writes message rows inside its own transactions; `add`
 * here only inserts rumors the table does not already hold, and `remove`
 * reports success once the rumor is absent.
 */
export class RumorDatabase {
    database;
    #notifications;
    inserted$;
    removed$;
    constructor(database) {
        this.#notifications = observableMessages(database);
        this.database = this.#notifications.database;
        this.inserted$ = this.#notifications.inserted.asObservable();
        this.removed$ = this.#notifications.removed.asObservable();
    }
    async #query(filters) {
        const list = Array.isArray(filters) ? filters : [filters];
        const byId = new Map();
        // Each filter's limit applies to that filter alone (NIP-01).
        for (const rows of await Promise.all(list.map((filter) => this.database.messages.query(filter))))
            for (const row of rows)
                if (!isExpired(row))
                    byId.set(row.id, rumorOfRow(row));
        return [...byId.values()];
    }
    async hasEvent(id) {
        const row = await this.database.messages.get(id);
        return row !== undefined && !isExpired(row);
    }
    async getEvent(id) {
        const row = await this.database.messages.get(id);
        return row && !isExpired(row) ? rumorOfRow(row) : undefined;
    }
    #replaceableFilter(kind, pubkey, identifier) {
        const filter = { kinds: [kind], authors: [pubkey] };
        if (isAddressableKind(kind))
            filter["#d"] = [identifier ?? ""];
        return filter;
    }
    async hasReplaceable(kind, pubkey, identifier) {
        return (await this.getReplaceable(kind, pubkey, identifier)) !== undefined;
    }
    async getReplaceable(kind, pubkey, identifier) {
        return (await this.getReplaceableHistory(kind, pubkey, identifier))?.[0];
    }
    async getReplaceableHistory(kind, pubkey, identifier) {
        const rumors = (await this.getTimeline(this.#replaceableFilter(kind, pubkey, identifier))).filter((rumor) => !isAddressableKind(kind) ||
            getReplaceableIdentifier(rumor) === (identifier ?? ""));
        return rumors.length ? rumors : undefined;
    }
    getByFilters(filters) {
        return this.#query(filters);
    }
    async getTimeline(filters) {
        return (await this.#query(filters)).sort((a, b) => b.created_at - a.created_at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    }
    async add(rumor) {
        await this.#notifications.transaction(async (tx) => {
            if (await tx.messages.get(rumor.id))
                return;
            const deadline = await tx.messageRetention.get(rumor.id);
            const row = messageRow(rumor);
            if (deadline != null)
                row.expiresAt = deadline;
            if (!isExpired(row))
                await tx.messages.put(row);
        });
        return rumor;
    }
    async remove(rumor) {
        const id = typeof rumor === "string" ? rumor : rumor.id;
        await this.#notifications.transaction((tx) => deleteMessageRow(tx, id));
        return true;
    }
    async removeByFilters(filters) {
        const rumors = await this.#query(filters);
        if (!rumors.length)
            return 0;
        await this.#notifications.transaction(async (tx) => {
            for (const rumor of rumors)
                await deleteMessageRow(tx, rumor.id);
        });
        return rumors.length;
    }
}
