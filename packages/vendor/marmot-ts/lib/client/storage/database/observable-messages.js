import { Subject } from "rxjs";
import { rumorOfRow } from "./message-database.js";
import { isExpired } from "./query.js";
const connections = new WeakMap();
/** Wrap once so sessions and rumor adapters observe the same transaction boundary. */
export function observableMessages(database) {
    const existing = connections.get(database);
    if (existing)
        return existing;
    let tail = Promise.resolve();
    const notifications = {
        inserted: new Subject(),
        removed: new Subject(),
        retentionChanged: new Subject(),
        database: undefined,
        transaction(operation) {
            const write = tail.then(async () => {
                const before = new Map();
                const after = new Map();
                const result = await database.transaction(async (tx) => {
                    const remember = (id) => {
                        if (!before.has(id))
                            before.set(id, tx.messages.get(id));
                        return before.get(id);
                    };
                    const messages = new Proxy(tx.messages, {
                        get(target, key) {
                            if (key === "put")
                                return async (row) => {
                                    await remember(row.id);
                                    await tx.messages.put(row);
                                };
                            if (key === "delete")
                                return async (id) => {
                                    await remember(id);
                                    await tx.messages.delete(id);
                                };
                            const value = Reflect.get(target, key);
                            return typeof value === "function" ? value.bind(target) : value;
                        },
                    });
                    const value = await operation(new Proxy(tx, {
                        get(target, key) {
                            if (key === "messages")
                                return messages;
                            if (key === "clear" && target.clear)
                                return async () => {
                                    for (const row of await tx.messages.allForCleanup())
                                        if (!before.has(row.id))
                                            before.set(row.id, Promise.resolve(row));
                                    await target.clear();
                                };
                            const value = Reflect.get(target, key);
                            return typeof value === "function" ? value.bind(target) : value;
                        },
                    }));
                    for (const id of before.keys())
                        after.set(id, await tx.messages.get(id));
                    return value;
                });
                for (const [id, previous] of before) {
                    const old = await previous;
                    const current = after.get(id);
                    if (old && current && old.expiresAt !== current.expiresAt)
                        notifications.retentionChanged.next({
                            id,
                            expiresAt: current.expiresAt,
                        });
                    else if (old && !current)
                        notifications.removed.next(rumorOfRow(old));
                    else if (current && !old && !isExpired(current))
                        notifications.inserted.next(rumorOfRow(current));
                }
                return result;
            });
            tail = write.catch(() => { });
            return write;
        },
    };
    notifications.database = {
        group: () => database.group(),
        publication: () => database.publication(),
        history: database.history,
        disbandCandidates: database.disbandCandidates,
        wrappers: database.wrappers,
        effects: database.effects,
        backfill: database.backfill,
        messages: database.messages,
        messageRetention: database.messageRetention,
        deliveries: database.deliveries,
        mediaSecrets: database.mediaSecrets,
        mediaSecretRefs: database.mediaSecretRefs,
        transaction: (operation) => notifications.transaction(operation),
        close: () => database.close(),
    };
    connections.set(database, notifications);
    connections.set(notifications.database, notifications);
    return notifications;
}
