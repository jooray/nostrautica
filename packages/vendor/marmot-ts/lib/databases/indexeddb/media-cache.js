/** @module @category Storage */
import { openDB } from "idb";
import { assertMediaCacheKey, } from "../../client/media/media-cache.js";
const SCHEMA_VERSION = 1;
/** Every key of one group: `[groupId]` sorts before `[groupId, hash]`, `[groupId, []]` after. */
function groupRange(groupId) {
    return IDBKeyRange.bound([groupId], [groupId, []]);
}
/**
 * A persistent media cache in the global IndexedDB (browsers, workers), in
 * the database `<prefix>:media`. Metadata (`entries`) and bodies (`bodies`)
 * are separate stores written in one transaction, so `list()` never loads a
 * body. Nothing is evicted automatically: call `client.media.evict()`. A
 * quota error rejects the `put`, which the client treats as "not cached".
 *
 * Bodies are stored as given (plaintext unless wrapped with
 * `encryptedMediaCache`).
 */
export function indexedDBMediaCache(options = {}) {
    if (!globalThis.indexedDB || !globalThis.IDBKeyRange)
        throw new Error("IndexedDB is not available");
    const name = `${options.prefix ?? "marmot"}:media`;
    let connection;
    const db = () => (connection ??= openDB(name, SCHEMA_VERSION, {
        upgrade(database) {
            const entries = database.createObjectStore("entries", {
                keyPath: ["groupId", "hash"],
            });
            entries.createIndex("groupId", "groupId");
            entries.createIndex("lastAccessedAt", "lastAccessedAt");
            database.createObjectStore("bodies");
        },
        blocking() {
            // Let a newer schema (or a deletion) proceed; reopen on next use.
            void connection?.then((database) => database.close());
            connection = undefined;
        },
    }).catch((error) => {
        connection = undefined;
        throw error;
    }));
    const get = async (groupId, hash) => {
        assertMediaCacheKey(groupId, hash);
        const body = await (await db()).get("bodies", [groupId, hash]);
        return body instanceof Uint8Array ? new Uint8Array(body) : undefined;
    };
    return {
        get,
        async getStream(groupId, hash) {
            const body = await get(groupId, hash);
            return body && new Blob([body]).stream();
        },
        async put(entry, body) {
            assertMediaCacheKey(entry.groupId, entry.hash);
            const tx = (await db()).transaction(["entries", "bodies"], "readwrite");
            const row = { ...entry, lastAccessedAt: Date.now() };
            await Promise.all([
                tx.objectStore("entries").put(row),
                tx.objectStore("bodies").put(body.slice(), [entry.groupId, entry.hash]),
                tx.done,
            ]);
        },
        async delete(groupId, hash) {
            assertMediaCacheKey(groupId, hash);
            const tx = (await db()).transaction(["entries", "bodies"], "readwrite");
            await Promise.all([
                tx.objectStore("entries").delete([groupId, hash]),
                tx.objectStore("bodies").delete([groupId, hash]),
                tx.done,
            ]);
        },
        async list(groupId) {
            if (groupId !== undefined)
                assertMediaCacheKey(groupId);
            const database = await db();
            const rows = groupId === undefined
                ? await database.getAll("entries")
                : await database.getAllFromIndex("entries", "groupId", groupId);
            return rows.map((row) => ({ ...row }));
        },
        async groups() {
            const groups = [];
            let cursor = await (await db())
                .transaction("entries")
                .store.index("groupId")
                .openKeyCursor(null, "nextunique");
            while (cursor) {
                groups.push(cursor.key);
                cursor = await cursor.continue();
            }
            return groups;
        },
        async clear(groupId) {
            if (groupId !== undefined)
                assertMediaCacheKey(groupId);
            const tx = (await db()).transaction(["entries", "bodies"], "readwrite");
            const stores = [tx.objectStore("entries"), tx.objectStore("bodies")];
            await Promise.all([
                ...stores.map((store) => groupId === undefined
                    ? store.clear()
                    : store.delete(groupRange(groupId))),
                tx.done,
            ]);
        },
        async touch(groupId, hash, at) {
            assertMediaCacheKey(groupId, hash);
            const tx = (await db()).transaction("entries", "readwrite");
            const row = await tx.store.get([
                groupId,
                hash,
            ]);
            if (row && at > row.lastAccessedAt)
                await tx.store.put({ ...row, lastAccessedAt: at });
            await tx.done;
        },
        async estimate() {
            const storage = globalThis.navigator?.storage;
            if (!storage?.estimate)
                return {};
            const { usage, quota } = await storage.estimate();
            return {
                ...(usage !== undefined ? { usage } : {}),
                ...(quota !== undefined ? { quota } : {}),
            };
        },
        async close() {
            const open = connection;
            connection = undefined;
            (await open?.catch(() => undefined))?.close();
        },
    };
}
