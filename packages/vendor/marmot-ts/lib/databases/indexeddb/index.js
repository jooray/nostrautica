/**
 * IndexedDB adapter for {@link MarmotDatabase}: one IndexedDB database per
 * group plus one for the account, each transaction one native `readwrite`
 * transaction across every object store. Built on
 * [`idb`](https://github.com/jakearchibald/idb), so it uses the global
 * `indexedDB` (browsers, workers, or `fake-indexeddb/auto` in tests).
 *
 * Values are stored as given (plaintext). Wrap the browser storage with your
 * own encryption if the device threat model requires it.
 *
 * @module @category Storage
 */
import { deleteDB, openDB, unwrap, } from "idb";
import { applyGroupUpdate, compareMessages, historyNodeOf, indexTags, compileMessageFilter, matchesMessage, } from "../../client/storage/database/query.js";
/** Versions 3 and newer are upgraded in place. */
const SCHEMA_VERSION = 6;
/** Key of the singleton group record in the `group` store. */
const GROUP_KEY = "group";
/** Key of the singleton pending publication in the `publication` store. */
const PUBLICATION_KEY = "publication";
const GROUP_STORES = [
    "group",
    "publication",
    "historyNodes",
    "historyStates",
    "disbandCandidates",
    "wrappers",
    "effects",
    "backfill",
    "messages",
    "messageRetention",
    "deliveries",
    "mediaSecrets",
    "mediaSecretRefs",
];
const ACCOUNT_STORES = ["keyPackages", "invites", "groups", "intents"];
/**
 * Splits a history row into its node and state records. `nodes()` then reads
 * only the small `historyNodes` store, since IndexedDB cannot read part of a
 * record. Both records are always written and deleted together.
 */
function splitHistoryRow(row) {
    const { snapshot, commit, ownCommitStamp } = row;
    const state = { tag: row.tag, snapshot };
    if (commit !== undefined)
        state.commit = commit;
    if (ownCommitStamp !== undefined)
        state.ownCommitStamp = ownCommitStamp;
    return [historyNodeOf(row), state];
}
/** Joins a node record with its state record; throws if only one exists. */
function joinHistoryRow(node, state) {
    if (!node && !state)
        return undefined;
    if (!node || !state)
        throw new Error("IndexedDB history row incomplete");
    return { ...node, ...state };
}
/**
 * Hidden, adapter-only fields kept on stored rows for indexing and stripped
 * on read: `_tags` holds a message's {@link indexTags} keys paired with its
 * `createdAt` (so tag lookups are time-ordered like kind and author), `_evidence`
 * marks deliveries that hold evidence (a sparse index).
 */
const HIDDEN = ["_tags", "_evidence", "_witnessRumorId"];
/** Removes adapter-only fields and absent optionals from a stored row. */
function clean(row) {
    if (!row || typeof row !== "object")
        return row;
    const copy = { ...row };
    for (const key of HIDDEN)
        delete copy[key];
    for (const key of Object.keys(copy))
        if (copy[key] === undefined)
            delete copy[key];
    return copy;
}
function byId(a, b) {
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}
/** Drops every existing store; the schema is recreated from scratch. */
function reset(db) {
    for (const name of [...db.objectStoreNames])
        db.deleteObjectStore(name);
}
function upgradeGroup(db) {
    reset(db);
    db.createObjectStore("group");
    db.createObjectStore("publication");
    db.createObjectStore("historyNodes", { keyPath: "tag" });
    db.createObjectStore("historyStates", { keyPath: "tag" });
    db.createObjectStore("disbandCandidates", { keyPath: "commitDigest" });
    const wrappers = db.createObjectStore("wrappers", { keyPath: "id" });
    wrappers.createIndex("sync", "created_at");
    wrappers.createIndex("epoch", "epoch");
    db.createObjectStore("effects", { keyPath: "digest" }).createIndex("state", "state");
    db.createObjectStore("backfill", { keyPath: "relay" });
    const messages = db.createObjectStore("messages", { keyPath: "id" });
    messages.createIndex("createdAt", ["createdAt", "id"]);
    messages.createIndex("kind", ["kind", "createdAt", "id"]);
    messages.createIndex("pubkey", ["pubkey", "createdAt", "id"]);
    // Each `[tagKey, createdAt]` entry is its own (array) index key.
    messages.createIndex("tags", "_tags", { multiEntry: true });
    const deliveries = db.createObjectStore("deliveries", { keyPath: "id" });
    deliveries.createIndex("rumorId", "rumorId");
    // Sparse: only rows holding evidence carry the indexed flag.
    deliveries.createIndex("evidence", "_evidence");
}
function upgradeAccount(db) {
    reset(db);
    db.createObjectStore("keyPackages", { keyPath: "ref" });
    const invites = db.createObjectStore("invites", { keyPath: "id" });
    invites.createIndex("state", "state");
    invites.createIndex("rumorId", "rumorId");
    db.createObjectStore("groups", { keyPath: "id" });
    db.createObjectStore("intents", { keyPath: "id" });
}
/** A lazily opened IndexedDB connection. */
class Connection {
    name;
    stores;
    upgrade;
    #db;
    #closed = false;
    constructor(name, stores, upgrade) {
        this.name = name;
        this.stores = stores;
        this.upgrade = upgrade;
    }
    #open() {
        if (this.#closed)
            return Promise.reject(new Error("Database is closed"));
        if (this.#db)
            return this.#db;
        const opening = openDB(this.name, SCHEMA_VERSION, {
            upgrade: (db, oldVersion, _newVersion, tx) => {
                if (oldVersion === 3) {
                    if (db.objectStoreNames.contains("wrappers"))
                        tx.objectStore("wrappers").createIndex("sync", "created_at");
                }
                else if (oldVersion < 3)
                    this.upgrade(db);
                const group = db.objectStoreNames.contains("messages");
                if (group && oldVersion < 5) {
                    db.createObjectStore("messageRetention");
                    tx.objectStore("deliveries").createIndex("witness", "_witnessRumorId");
                    for (const name of ["messages", "deliveries"])
                        tx.objectStore(name).createIndex("expiry", [
                            "expiresAt.length",
                            "expiresAt",
                        ]);
                }
                if (group && oldVersion < 6) {
                    db.createObjectStore("mediaSecrets", { keyPath: "id" }).createIndex("stateTag", "stateTag");
                    const refs = db.createObjectStore("mediaSecretRefs", {
                        keyPath: "id",
                    });
                    refs.createIndex("rumorId", "rumorId");
                    refs.createIndex("stateTag", "stateTag");
                    refs.createIndex("ciphertextSha256", "ciphertextSha256");
                }
            },
            // Another context deleting or upgrading the database closes this one.
            blocking: () => void this.close(),
        });
        // A failed open (a blocked upgrade, a transient I/O error) is retried by
        // the next call instead of failing every later one.
        this.#db = opening.catch((error) => {
            if (this.#db === guarded)
                this.#db = undefined;
            throw error;
        });
        const guarded = this.#db;
        return guarded;
    }
    /** One store in its own readonly transaction, for reads outside `write`. */
    read = async (name) => (await this.#open()).transaction(name, "readonly").store;
    /** Several stores in one readonly transaction, for consistent reads. */
    readMany = async (names) => {
        const tx = (await this.#open()).transaction(names, "readonly");
        return names.map((name) => tx.objectStore(name));
    };
    /** Runs `work` in one strict-durability readwrite transaction. */
    async write(work) {
        const db = await this.#open();
        const tx = db.transaction(this.stores, "readwrite", {
            durability: "strict",
        });
        // Observed below; this only keeps an early abort from going unhandled.
        tx.done.catch(() => undefined);
        try {
            const result = await work(tx);
            await tx.done;
            return result;
        }
        catch (error) {
            try {
                tx.abort();
            }
            catch {
                // Already finished.
            }
            await tx.done.catch(() => undefined);
            throw error;
        }
    }
    async close() {
        this.#closed = true;
        (await this.#db?.catch(() => undefined))?.close();
    }
}
/** Row helpers over a {@link StoreSource}. */
function rows(store) {
    return {
        get: async (name, key) => {
            const row = await (await store(name)).get(key);
            return row === undefined ? undefined : clean(row);
        },
        /** All rows of a store, or of an index when `index` is given. */
        all: async (name, index, key) => {
            const source = await store(name);
            const found = index
                ? await source.index(index).getAll(key)
                : await source.getAll();
            return found.map((row) => clean(row));
        },
    };
}
/** Put/delete for one store of a write transaction. */
function writer(tx, name) {
    return {
        put: async (row) => {
            await tx.objectStore(name).put(row);
        },
        delete: async (key) => {
            await tx.objectStore(name).delete(key);
        },
    };
}
// ---------------------------------------------------------------------------
// Messages
// ---------------------------------------------------------------------------
/**
 * Keys read per clause when sizing it. A clause under the cap yields its
 * exact key set; larger clauses are only walked. Bounded `getAllKeys` stays
 * cheap where `count()` scans the whole range.
 */
const PROBE_LIMIT = 1024;
/** Candidate sets up to this size are loaded directly rather than walked. */
const LOAD_LIMIT = 256;
/**
 * Collects matching rows newest first. With a limit it is done once the limit
 * is met and the timestamp has moved on, so same-second ties are complete
 * before the final sort.
 */
function collector(plan) {
    const found = [];
    return {
        found,
        done: (createdAt) => plan.limit !== undefined &&
            found.length >= plan.limit &&
            createdAt < found.at(-1).createdAt,
        add: (row) => {
            if (matchesMessage(row, plan))
                found.push(row);
        },
    };
}
/** Walks one range newest first, reading each row. */
async function walkRows(index, range, plan) {
    const out = collector(plan);
    for (let cursor = await index.openCursor(range, "prev"); cursor; cursor = await cursor.continue()) {
        const row = clean(cursor.value);
        if (out.done(row.createdAt))
            break;
        out.add(row);
    }
    return out.found;
}
/**
 * Walks one clause range newest first by key alone, reading only rows among
 * `candidates`, so a limited query skips non-candidates without loading them.
 */
async function walkCandidates(store, index, range, candidates, plan) {
    const out = collector(plan);
    for (let cursor = await index.openKeyCursor(range, "prev"); cursor; cursor = await cursor.continue()) {
        if (out.done(cursor.key[1]))
            break;
        const id = cursor.primaryKey;
        if (candidates.has(id))
            out.add(clean(await store.get(id)));
    }
    return out.found;
}
/** Loads rows by primary key, keeping the matches. */
async function loadRows(store, ids, plan) {
    const rows = await Promise.all([...ids].map((id) => store.get(id)));
    return rows.flatMap((row) => {
        if (row === undefined)
            return [];
        const message = clean(row);
        return matchesMessage(message, plan) ? [message] : [];
    });
}
/**
 * Answers one filter, borrowing nostr-idb's approach: each index clause
 * (`&`/`#` tags, kinds, authors) is probed for at most
 * {@link PROBE_LIMIT} keys, and the exact key sets of small clauses are
 * intersected. Small candidate sets are loaded directly; otherwise the
 * smallest clause is walked newest first, by key when there are candidates
 * to check, so a limited query reads about `limit` rows.
 */
async function queryMessages(store, filter) {
    const plan = compileMessageFilter(filter);
    if (!plan.possible)
        return [];
    const finish = (rows) => {
        const unique = [...new Map(rows.map((row) => [row.id, row])).values()];
        unique.sort(compareMessages);
        return plan.limit === undefined ? unique : unique.slice(0, plan.limit);
    };
    if (plan.ids)
        return finish(await loadRows(store, new Set(plan.ids), plan));
    const since = plan.since ?? -Infinity;
    const until = plan.until ?? Infinity;
    const clause = (index, values) => ({
        index,
        ranges: values.map((value) => IDBKeyRange.bound([value, since], [value, until, []])),
    });
    const clauses = [
        ...plan.allTags.map((key) => clause("tags", [key])),
        ...plan.anyTags.map((keys) => clause("tags", keys)),
    ];
    if (plan.kinds)
        clauses.push(clause("kind", plan.kinds));
    if (plan.authors)
        clauses.push(clause("pubkey", plan.authors));
    if (!clauses.length) {
        const index = store.index("createdAt");
        const time = IDBKeyRange.bound([since], [until, []]);
        if (plan.limit !== undefined)
            return finish(await walkRows(index, time, plan));
        return finish((await index.getAll(time))
            .map((row) => clean(row))
            .filter((row) => matchesMessage(row, plan)));
    }
    // Sizing only pays off when there is something to intersect.
    if (clauses.length > 1)
        await Promise.all(clauses.map(async (clause) => {
            const index = store.index(clause.index);
            const parts = await Promise.all(clause.ranges.map((range) => index.getAllKeys(range, PROBE_LIMIT)));
            if (parts.every((part) => part.length < PROBE_LIMIT))
                clause.keys = new Set(parts.flat());
        }));
    const sized = clauses
        .filter((clause) => clause.keys)
        .sort((a, b) => a.keys.size - b.keys.size);
    let candidates;
    for (const { keys } of sized)
        candidates = candidates
            ? new Set([...candidates].filter((id) => keys.has(id)))
            : keys;
    if (candidates?.size === 0)
        return [];
    if (candidates && (plan.limit === undefined || candidates.size <= LOAD_LIMIT))
        return finish(await loadRows(store, candidates, plan));
    // Walk the smallest clause; every range is newest first.
    const driver = sized[0] ?? clauses[0];
    const index = store.index(driver.index);
    if (plan.limit === undefined) {
        const rows = await Promise.all(driver.ranges.map((range) => index.getAll(range)));
        return finish(rows
            .flat()
            .map((row) => clean(row))
            .filter((row) => matchesMessage(row, plan)));
    }
    // Candidates narrower than the driver are checked by key before loading.
    const narrower = candidates && candidates.size < (driver.keys?.size ?? Infinity)
        ? candidates
        : undefined;
    const walks = await Promise.all(driver.ranges.map((range) => narrower
        ? walkCandidates(store, index, range, narrower, plan)
        : walkRows(index, range, plan)));
    return finish(walks.flat());
}
// ---------------------------------------------------------------------------
// Group database
// ---------------------------------------------------------------------------
function groupReader(store, stores) {
    function expiry(table) {
        const index = async () => (await store(table)).index("expiry");
        return {
            due: async (now) => {
                const range = IDBKeyRange.upperBound([now.length, now]);
                return (await (await index()).getAll(range)).map((clean));
            },
            nextExpiry: async () => {
                const cursor = await (await index()).openKeyCursor();
                return cursor ? cursor.key[1] : undefined;
            },
        };
    }
    const { get, all } = rows(store);
    const historyStores = () => stores(["historyNodes", "historyStates"]);
    return {
        group: async () => (await get("group", GROUP_KEY)) ?? {},
        publication: () => get("publication", PUBLICATION_KEY),
        history: {
            nodes: () => all("historyNodes"),
            get: async (tag) => {
                const [nodes, states] = await historyStores();
                const [node, state] = await Promise.all([
                    nodes.get(tag),
                    states.get(tag),
                ]);
                return joinHistoryRow(node === undefined ? undefined : clean(node), state === undefined ? undefined : clean(state));
            },
            all: async () => {
                const [nodes, states] = await historyStores();
                const [nodeRows, stateRows] = await Promise.all([
                    nodes.getAll(),
                    states.getAll(),
                ]);
                const byTag = new Map(stateRows.map((row) => {
                    const state = clean(row);
                    return [state.tag, state];
                }));
                const joined = nodeRows.map((row) => {
                    const node = clean(row);
                    const state = byTag.get(node.tag);
                    byTag.delete(node.tag);
                    return joinHistoryRow(node, state);
                });
                if (byTag.size)
                    throw new Error("IndexedDB history row incomplete");
                return joined;
            },
        },
        disbandCandidates: {
            all: () => all("disbandCandidates"),
        },
        wrappers: {
            getSyncPairs: async (since, until) => {
                const index = (await store("wrappers")).index("sync");
                const pairs = [];
                let cursor = await index.openKeyCursor(IDBKeyRange.bound(since, until));
                while (cursor) {
                    pairs.push({
                        id: String(cursor.primaryKey),
                        created_at: Number(cursor.key),
                    });
                    cursor = await cursor.continue();
                }
                return pairs;
            },
            all: () => all("wrappers"),
            get: (id) => get("wrappers", id),
        },
        effects: {
            all: () => all("effects"),
            get: (digest) => get("effects", digest),
            // Index order within one state is primary-key (digest) order.
            byState: (state) => all("effects", "state", state),
        },
        backfill: {
            all: () => all("backfill"),
            get: (relay) => get("backfill", relay),
        },
        messageRetention: {
            get: (id) => get("messageRetention", id),
        },
        messages: {
            ...expiry("messages"),
            all: () => all("messages"),
            get: (id) => get("messages", id),
            query: async (filter) => queryMessages(await store("messages"), filter),
        },
        deliveries: {
            ...expiry("deliveries"),
            all: () => all("deliveries"),
            byRumor: async (rumorId) => (await all("deliveries", "rumorId", rumorId)).sort(byId),
            countByRumor: async (rumorId) => {
                const deliveries = await store("deliveries");
                const [total, witnesses] = await Promise.all([
                    deliveries.index("rumorId").count(rumorId),
                    deliveries.index("witness").count(rumorId),
                ]);
                return total - witnesses;
            },
            withWitness: async () => (await all("deliveries", "witness")).sort(byId),
            withEvidence: async () => (await all("deliveries", "evidence")).sort(byId),
        },
        mediaSecrets: {
            get: (componentId, stateTag) => get("mediaSecrets", `${componentId}:${stateTag}`),
            list: async () => (await all("mediaSecrets")).map(({ secret, ...info }) => {
                secret.fill(0);
                return info;
            }),
        },
        mediaSecretRefs: {
            all: () => all("mediaSecretRefs"),
            byRumor: async (rumorId) => (await all("mediaSecretRefs", "rumorId", rumorId)).sort(byId),
            countByState: async (stateTag) => (await store("mediaSecretRefs")).index("stateTag").count(stateTag),
            byCiphertext: async (hash) => (await all("mediaSecretRefs", "ciphertextSha256", hash)).sort(byId),
        },
    };
}
function groupTransaction(tx) {
    const reader = groupReader((name) => tx.objectStore(name), (names) => names.map((name) => tx.objectStore(name)));
    const w = (name) => writer(tx, name);
    return {
        ...reader,
        clear: async () => {
            await Promise.all(GROUP_STORES.map((name) => tx.objectStore(name).clear()));
        },
        updateGroup: async (update) => {
            const store = tx.objectStore("group");
            const current = clean((await store.get(GROUP_KEY)) ?? {});
            const next = clean(applyGroupUpdate(current, update));
            // A record with every field cleared is no record at all.
            if (Object.keys(next).length)
                await store.put(next, GROUP_KEY);
            else
                await store.delete(GROUP_KEY);
        },
        setPublication: async (row) => {
            const store = tx.objectStore("publication");
            if (row)
                await store.put(row, PUBLICATION_KEY);
            else
                await store.delete(PUBLICATION_KEY);
        },
        history: {
            ...reader.history,
            put: async (row) => {
                const [node, state] = splitHistoryRow(row);
                await tx.objectStore("historyNodes").put(node);
                await tx.objectStore("historyStates").put(state);
            },
            delete: async (tag) => {
                await tx.objectStore("historyNodes").delete(tag);
                await tx.objectStore("historyStates").delete(tag);
            },
        },
        disbandCandidates: {
            ...reader.disbandCandidates,
            put: w("disbandCandidates").put,
            clear: async () => {
                await tx.objectStore("disbandCandidates").clear();
            },
        },
        wrappers: {
            ...reader.wrappers,
            ...w("wrappers"),
            deleteBelow: async (floor, except = []) => {
                const keep = new Set(except);
                const store = tx.objectStore("wrappers");
                const ids = await store
                    .index("epoch")
                    .getAllKeys(IDBKeyRange.upperBound(floor, true));
                await Promise.all(ids.flatMap((id) => keep.has(id) ? [] : [store.delete(id)]));
            },
        },
        effects: { ...reader.effects, ...w("effects") },
        backfill: { ...reader.backfill, ...w("backfill") },
        messages: {
            ...reader.messages,
            allForCleanup: reader.messages.all,
            ...w("messages"),
            put: (row) => w("messages").put({
                ...row,
                _tags: indexTags(row.tags).map((key) => [key, row.createdAt]),
            }),
        },
        deliveries: {
            ...reader.deliveries,
            allForCleanup: reader.deliveries.all,
            ...w("deliveries"),
            put: (row) => w("deliveries").put({
                ...row,
                ...(row.evidence && { _evidence: 1 }),
                ...(row.witness && { _witnessRumorId: row.rumorId }),
            }),
        },
        messageRetention: {
            ...reader.messageRetention,
            put: async (id, deadline) => {
                const request = unwrap(tx.objectStore("messageRetention")).add(deadline, id);
                // INSERT OR IGNORE: racing inserts inside this transaction must also
                // preserve the first pin. A duplicate is not a transaction failure.
                await new Promise((resolve, reject) => {
                    request.onsuccess = () => resolve();
                    request.onerror = (event) => {
                        if (request.error?.name !== "ConstraintError")
                            return reject(request.error);
                        event.preventDefault();
                        event.stopPropagation();
                        resolve();
                    };
                });
            },
            clear: () => tx.objectStore("messageRetention").clear(),
        },
        mediaSecrets: {
            ...reader.mediaSecrets,
            put: w("mediaSecrets").put,
            delete: (componentId, stateTag) => w("mediaSecrets").delete(`${componentId}:${stateTag}`),
        },
        mediaSecretRefs: {
            ...reader.mediaSecretRefs,
            ...w("mediaSecretRefs"),
            clear: () => tx.objectStore("mediaSecretRefs").clear(),
        },
    };
}
function groupDatabase(connection, onClose) {
    return {
        // Each read outside a transaction runs in its own readonly transaction.
        ...groupReader(connection.read, connection.readMany),
        transaction: (fn) => connection.write((tx) => fn(groupTransaction(tx))),
        close: async () => {
            onClose();
            await connection.close();
        },
    };
}
function groupDatabases(prefix) {
    const open = new Map();
    const name = (groupId) => `${prefix}:group:${groupId}`;
    return {
        async list() {
            if (typeof indexedDB.databases !== "function")
                throw new Error("IndexedDB database enumeration is not available");
            const start = name("");
            return (await indexedDB.databases())
                .flatMap(({ name }) => name?.startsWith(start) ? [name.slice(start.length)] : [])
                .sort();
        },
        async open(groupId) {
            const connection = new Connection(name(groupId), GROUP_STORES, upgradeGroup);
            let set = open.get(groupId);
            if (!set)
                open.set(groupId, (set = new Set()));
            set.add(connection);
            // Forget closed connections; only open ones need closing on drop.
            return groupDatabase(connection, () => {
                const connections = open.get(groupId);
                connections?.delete(connection);
                if (connections?.size === 0)
                    open.delete(groupId);
            });
        },
        async drop(groupId) {
            await Promise.all([...(open.get(groupId) ?? [])].map((c) => c.close()));
            open.delete(groupId);
            await deleteDB(name(groupId));
        },
    };
}
// ---------------------------------------------------------------------------
// Account database
// ---------------------------------------------------------------------------
function accountReader(store) {
    const { get, all } = rows(store);
    return {
        keyPackages: {
            get: (ref) => get("keyPackages", ref),
            all: () => all("keyPackages"),
        },
        invites: {
            all: () => all("invites"),
            get: (id) => get("invites", id),
            byState: async (state) => (await all("invites", "state", state)).sort((a, b) => a.receivedAt - b.receivedAt || byId(a, b)),
            byRumor: async (rumorId) => {
                const row = await (await store("invites"))
                    .index("rumorId")
                    .get(rumorId);
                return row === undefined ? undefined : clean(row);
            },
        },
        groups: {
            get: (id) => get("groups", id),
            all: () => all("groups"),
        },
        intents: { all: () => all("intents") },
    };
}
function accountTransaction(tx) {
    const reader = accountReader((name) => tx.objectStore(name));
    return {
        keyPackages: { ...reader.keyPackages, ...writer(tx, "keyPackages") },
        invites: { ...reader.invites, ...writer(tx, "invites") },
        groups: { ...reader.groups, ...writer(tx, "groups") },
        intents: { ...reader.intents, ...writer(tx, "intents") },
    };
}
function accountDatabase(connection) {
    return {
        ...accountReader(connection.read),
        transaction: (fn) => connection.write((tx) => fn(accountTransaction(tx))),
        close: () => connection.close(),
    };
}
/** A {@link MarmotDatabase} stored in the global IndexedDB (browsers, workers). */
export function indexedDBDatabase(options = {}) {
    if (!globalThis.indexedDB || !globalThis.IDBKeyRange)
        throw new Error("IndexedDB is not available");
    const prefix = options.prefix ?? "marmot";
    return {
        account: accountDatabase(new Connection(`${prefix}:account`, ACCOUNT_STORES, upgradeAccount)),
        groups: groupDatabases(prefix),
    };
}
export { indexedDBMediaCache, } from "./media-cache.js";
