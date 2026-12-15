/** @module @category Storage */
import { applyGroupUpdate, compareExpiry, historyNodeOf, selectMessages, } from "./query.js";
/** Deep-copies a row so callers never share objects or buffers with the store. */
const copy = (value) => structuredClone(value);
/**
 * Serializes transactions and gives each one a copy-on-write view of the
 * committed tables, swapped in only when the callback succeeds.
 */
class MemoryStore {
    names;
    committed;
    #queue = Promise.resolve();
    closed = false;
    constructor(names) {
        this.names = names;
        this.committed = MemoryStore.empty(names);
    }
    static empty(names) {
        return Object.fromEntries(names.map((name) => [name, new Map()]));
    }
    run(fn) {
        const task = this.#queue.then(async () => {
            if (this.closed)
                throw new Error("Database is closed");
            const working = { ...this.committed };
            const copied = new Set();
            const write = (table) => {
                if (!copied.has(table)) {
                    working[table] = new Map(working[table]);
                    copied.add(table);
                }
                return working[table];
            };
            const result = await fn(working, write);
            this.committed = working;
            return result;
        });
        this.#queue = task.catch(() => undefined);
        return task;
    }
}
const rows = (tables, table) => [...tables[table].values()].map((row) => copy(row));
const get = (tables, table, key) => {
    const row = tables[table].get(key);
    return row === undefined ? undefined : copy(row);
};
const byKey = (key) => (a, b) => key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0;
// ---------------------------------------------------------------------------
// Group database
// ---------------------------------------------------------------------------
const GROUP_TABLES = [
    "group",
    "publication",
    "history",
    "disbandCandidates",
    "wrappers",
    "effects",
    "backfill",
    "messages",
    "deliveries",
    "messagesExpiry",
    "messageRetention",
    "deliveriesExpiry",
    "mediaSecrets",
    "mediaSecretRefs",
];
function groupReader(tables) {
    function expiry(table) {
        const deadlines = () => tables()[`${table}Expiry`];
        return {
            due: async (now) => {
                const result = [];
                for (const [id, deadline] of deadlines())
                    if (compareExpiry(deadline, now) <= 0)
                        result.push(get(tables(), table, id));
                return result;
            },
            nextExpiry: async () => {
                let first;
                for (const deadline of deadlines().values())
                    if (first === undefined || compareExpiry(deadline, first) < 0)
                        first = deadline;
                return first;
            },
        };
    }
    const deliveries = () => rows(tables(), "deliveries");
    const byId = byKey((row) => row.id);
    const refs = () => rows(tables(), "mediaSecretRefs");
    const byRefId = byKey((row) => row.id);
    return {
        group: async () => get(tables(), "group", "group") ?? {},
        publication: async () => get(tables(), "publication", "publication"),
        history: {
            nodes: async () => rows(tables(), "history")
                .map(historyNodeOf)
                .sort(byKey((row) => row.tag)),
            get: async (tag) => get(tables(), "history", tag),
            all: async () => rows(tables(), "history").sort(byKey((row) => row.tag)),
        },
        disbandCandidates: {
            all: async () => rows(tables(), "disbandCandidates").sort(byKey((row) => row.commitDigest)),
        },
        wrappers: {
            getSyncPairs: async (since, until) => rows(tables(), "wrappers").flatMap(({ id, created_at }) => created_at !== undefined && created_at >= since && created_at <= until
                ? [{ id, created_at }]
                : []),
            all: async () => rows(tables(), "wrappers").sort(byKey((row) => row.id)),
            get: async (id) => get(tables(), "wrappers", id),
        },
        effects: {
            all: async () => rows(tables(), "effects").sort(byKey((row) => row.digest)),
            get: async (digest) => get(tables(), "effects", digest),
            byState: async (state) => rows(tables(), "effects")
                .filter((row) => row.state === state)
                .sort(byKey((row) => row.digest)),
        },
        backfill: {
            all: async () => rows(tables(), "backfill").sort(byKey((row) => row.relay)),
            get: async (relay) => get(tables(), "backfill", relay),
        },
        messageRetention: {
            get: async (id) => get(tables(), "messageRetention", id),
        },
        messages: {
            ...expiry("messages"),
            all: async () => rows(tables(), "messages").sort(byKey((row) => row.id)),
            get: async (id) => get(tables(), "messages", id),
            query: async (filter) => selectMessages(rows(tables(), "messages"), filter),
        },
        deliveries: {
            ...expiry("deliveries"),
            all: async () => deliveries().sort(byId),
            byRumor: async (rumorId) => deliveries()
                .filter((row) => row.rumorId === rumorId)
                .sort(byId),
            countByRumor: async (rumorId) => deliveries().filter((row) => row.rumorId === rumorId && row.witness === undefined).length,
            withWitness: async () => deliveries()
                .filter((row) => row.witness !== undefined)
                .sort(byId),
            withEvidence: async () => deliveries()
                .filter((row) => row.evidence !== undefined)
                .sort(byId),
        },
        mediaSecrets: {
            get: async (componentId, stateTag) => get(tables(), "mediaSecrets", `${componentId}:${stateTag}`),
            list: async () => rows(tables(), "mediaSecrets")
                .map(({ secret, ...info }) => {
                secret.fill(0);
                return info;
            })
                .sort(byKey((row) => row.id)),
        },
        mediaSecretRefs: {
            all: async () => refs().sort(byRefId),
            byRumor: async (rumorId) => refs()
                .filter((row) => row.rumorId === rumorId)
                .sort(byRefId),
            countByState: async (stateTag) => refs().filter((row) => row.stateTag === stateTag).length,
            byCiphertext: async (hash) => refs()
                .filter((row) => row.ciphertextSha256 === hash)
                .sort(byRefId),
        },
    };
}
class MemoryGroupDatabase {
    store;
    group;
    publication;
    history;
    disbandCandidates;
    wrappers;
    effects;
    backfill;
    messages;
    messageRetention;
    deliveries;
    mediaSecrets;
    mediaSecretRefs;
    constructor(store) {
        this.store = store;
        const reader = groupReader(() => store.committed);
        this.group = reader.group;
        this.publication = reader.publication;
        this.history = reader.history;
        this.disbandCandidates = reader.disbandCandidates;
        this.wrappers = reader.wrappers;
        this.effects = reader.effects;
        this.backfill = reader.backfill;
        this.messages = reader.messages;
        this.messageRetention = reader.messageRetention;
        this.deliveries = reader.deliveries;
        this.mediaSecrets = reader.mediaSecrets;
        this.mediaSecretRefs = reader.mediaSecretRefs;
    }
    transaction(fn) {
        return this.store.run((tables, write) => {
            const reader = groupReader(() => tables);
            const put = (table, key, row) => {
                write(table).set(key, copy(row));
            };
            const remove = (table, key) => {
                write(table).delete(key);
            };
            function expiringWrites(table) {
                const index = `${table}Expiry`;
                return {
                    put: async (row) => {
                        put(table, row.id, row);
                        if (row.expiresAt === undefined)
                            remove(index, row.id);
                        else
                            put(index, row.id, row.expiresAt);
                    },
                    delete: async (id) => {
                        remove(table, id);
                        remove(index, id);
                    },
                };
            }
            const tx = {
                ...reader,
                clear: async () => {
                    for (const table of GROUP_TABLES)
                        write(table).clear();
                },
                updateGroup: async (update) => {
                    const current = tables.group.get("group") ?? {};
                    const next = applyGroupUpdate(current, update);
                    // A record with every field cleared is no record at all.
                    if (Object.keys(next).length)
                        put("group", "group", next);
                    else
                        remove("group", "group");
                },
                setPublication: async (row) => {
                    if (row)
                        put("publication", "publication", row);
                    else
                        remove("publication", "publication");
                },
                history: {
                    ...reader.history,
                    put: async (row) => put("history", row.tag, row),
                    delete: async (tag) => remove("history", tag),
                },
                disbandCandidates: {
                    ...reader.disbandCandidates,
                    put: async (row) => put("disbandCandidates", row.commitDigest, row),
                    clear: async () => write("disbandCandidates").clear(),
                },
                wrappers: {
                    ...reader.wrappers,
                    put: async (row) => put("wrappers", row.id, row),
                    deleteBelow: async (floor, except = []) => {
                        const keep = new Set(except);
                        const table = write("wrappers");
                        for (const [id, row] of table)
                            if (row.epoch < floor && !keep.has(id))
                                table.delete(id);
                    },
                },
                effects: {
                    ...reader.effects,
                    put: async (row) => put("effects", row.digest, row),
                    delete: async (digest) => remove("effects", digest),
                },
                backfill: {
                    ...reader.backfill,
                    put: async (row) => put("backfill", row.relay, row),
                    delete: async (relay) => remove("backfill", relay),
                },
                messageRetention: {
                    ...reader.messageRetention,
                    put: async (id, deadline) => {
                        if (!tables.messageRetention.has(id))
                            put("messageRetention", id, deadline);
                    },
                    clear: async () => write("messageRetention").clear(),
                },
                messages: {
                    ...reader.messages,
                    allForCleanup: reader.messages.all,
                    ...expiringWrites("messages"),
                },
                deliveries: {
                    ...reader.deliveries,
                    allForCleanup: reader.deliveries.all,
                    ...expiringWrites("deliveries"),
                },
                mediaSecrets: {
                    ...reader.mediaSecrets,
                    put: async (row) => put("mediaSecrets", row.id, row),
                    delete: async (componentId, stateTag) => remove("mediaSecrets", `${componentId}:${stateTag}`),
                },
                mediaSecretRefs: {
                    ...reader.mediaSecretRefs,
                    put: async (row) => put("mediaSecretRefs", row.id, row),
                    delete: async (id) => remove("mediaSecretRefs", id),
                    clear: async () => write("mediaSecretRefs").clear(),
                },
            };
            return fn(tx);
        });
    }
    async close() { }
}
/** A standalone in-memory {@link MarmotGroupDatabase} (tests and demos). */
export function memoryGroupDatabase() {
    return new MemoryGroupDatabase(new MemoryStore(GROUP_TABLES));
}
/** In-memory {@link MarmotGroupDatabases}. Not durable. */
export class MemoryGroupDatabases {
    #stores = new Map();
    async open(groupId) {
        let store = this.#stores.get(groupId);
        if (!store) {
            store = new MemoryStore(GROUP_TABLES);
            this.#stores.set(groupId, store);
        }
        return new MemoryGroupDatabase(store);
    }
    async drop(groupId) {
        const store = this.#stores.get(groupId);
        if (store) {
            // Handles still open on a dropped database see it empty and read-only.
            store.closed = true;
            store.committed = MemoryStore.empty(GROUP_TABLES);
        }
        this.#stores.delete(groupId);
    }
    /** Ids of groups that currently have a database (for tests). */
    ids() {
        return [...this.#stores.keys()];
    }
    async list() {
        return this.ids().sort();
    }
}
// ---------------------------------------------------------------------------
// Account database
// ---------------------------------------------------------------------------
const ACCOUNT_TABLES = ["keyPackages", "invites", "groups", "intents"];
function accountReader(tables) {
    const byId = byKey((row) => row.id);
    const invites = () => rows(tables(), "invites");
    return {
        keyPackages: {
            get: async (ref) => get(tables(), "keyPackages", ref),
            all: async () => rows(tables(), "keyPackages").sort(byKey((row) => row.ref)),
        },
        invites: {
            all: async () => invites().sort(byId),
            get: async (id) => get(tables(), "invites", id),
            byState: async (state) => invites()
                .filter((row) => row.state === state)
                .sort((a, b) => a.receivedAt - b.receivedAt || byId(a, b)),
            byRumor: async (rumorId) => invites().find((row) => row.rumorId === rumorId),
        },
        groups: {
            get: async (id) => get(tables(), "groups", id),
            all: async () => rows(tables(), "groups").sort(byId),
        },
        intents: {
            all: async () => rows(tables(), "intents").sort(byId),
        },
    };
}
/** In-memory {@link MarmotAccountDatabase}. Not durable. */
export class MemoryAccountDatabase {
    /** @internal */
    store = new MemoryStore(ACCOUNT_TABLES);
    keyPackages;
    invites;
    groups;
    intents;
    constructor() {
        const reader = accountReader(() => this.store.committed);
        this.keyPackages = reader.keyPackages;
        this.invites = reader.invites;
        this.groups = reader.groups;
        this.intents = reader.intents;
    }
    transaction(fn) {
        return this.store.run((tables, write) => {
            const reader = accountReader(() => tables);
            const put = (table, key, row) => {
                write(table).set(key, copy(row));
            };
            const remove = (table, key) => {
                write(table).delete(key);
            };
            const tx = {
                keyPackages: {
                    ...reader.keyPackages,
                    put: async (row) => put("keyPackages", row.ref, row),
                    delete: async (ref) => remove("keyPackages", ref),
                },
                invites: {
                    ...reader.invites,
                    put: async (row) => put("invites", row.id, row),
                    delete: async (id) => remove("invites", id),
                },
                groups: {
                    ...reader.groups,
                    put: async (row) => put("groups", row.id, row),
                    delete: async (id) => remove("groups", id),
                },
                intents: {
                    ...reader.intents,
                    put: async (row) => put("intents", row.id, row),
                    delete: async (id) => remove("intents", id),
                },
            };
            return fn(tx);
        });
    }
    async close() { }
}
/** A fresh in-memory {@link MarmotDatabase} (tests, demos, ephemeral clients). */
export function memoryDatabase() {
    return {
        account: new MemoryAccountDatabase(),
        groups: new MemoryGroupDatabases(),
    };
}
