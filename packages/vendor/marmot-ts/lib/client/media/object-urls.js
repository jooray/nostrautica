/** @module @category Client - Media Cache */
/** Whether this runtime can create object URLs (`URL.createObjectURL`). */
export function objectUrlsSupported() {
    return (typeof URL !== "undefined" &&
        typeof URL.createObjectURL === "function" &&
        typeof URL.revokeObjectURL === "function");
}
/**
 * One object URL per cached body, shared through a reference count. Each
 * acquire returns its own handle; the URL is revoked when the last handle is
 * released, when the body is deleted, or on dispose. Handles that are garbage
 * collected without release are released by a `FinalizationRegistry` where
 * the runtime has one.
 *
 * @internal
 */
export class ObjectUrls {
    #urls = new Map();
    /** Deletion counters, so a URL is never created for a body deleted mid-read. */
    #allDeletions = 0;
    #deletions = new Map();
    #disposed = false;
    #deletionMark(groupId, key) {
        return `${this.#allDeletions}:${this.#deletions.get(groupId) ?? 0}:${this.#deletions.get(key) ?? 0}`;
    }
    #deleted(id) {
        this.#deletions.set(id, (this.#deletions.get(id) ?? 0) + 1);
    }
    #finalizer = typeof FinalizationRegistry === "function"
        ? new FinalizationRegistry((release) => release())
        : undefined;
    /** Number of live URLs, for tests and diagnostics. */
    get size() {
        return this.#urls.size;
    }
    /** Whether a URL is live for the body. */
    has(groupId, hash) {
        return this.#urls.has(`${groupId}:${hash}`);
    }
    /**
     * A handle for the body's URL, creating it from `blob()` (and pinning the
     * body with `pin`) when none is live.
     */
    async acquire(groupId, hash, blob, pin) {
        if (!objectUrlsSupported())
            throw new Error("Object URLs are not supported in this runtime; use get(), getBlob() or getStream()");
        if (this.#disposed)
            throw new Error("Media cache disposed");
        const key = `${groupId}:${hash}`;
        let shared = this.#urls.get(key);
        if (!shared) {
            const mark = this.#deletionMark(groupId, key);
            const body = await blob();
            if (!body)
                return undefined;
            // Deleted (or disposed) while it was read: no URL may outlive that.
            if (this.#disposed || mark !== this.#deletionMark(groupId, key))
                return undefined;
            // Another caller may have created it while the body was read.
            shared = this.#urls.get(key);
            if (!shared) {
                shared = {
                    url: URL.createObjectURL(body),
                    handles: 0,
                    unpin: pin?.() ?? (() => { }),
                };
                this.#urls.set(key, shared);
            }
        }
        return this.#handle(key, shared);
    }
    #handle(key, shared) {
        shared.handles++;
        const state = { released: false };
        const release = () => {
            if (state.released)
                return;
            state.released = true;
            // A revoked body's handles are already void.
            if (this.#urls.get(key) !== shared)
                return;
            if (--shared.handles > 0)
                return;
            this.#revoke(key, shared);
        };
        const handle = {
            url: shared.url,
            release: () => {
                this.#finalizer?.unregister(state);
                release();
            },
            [Symbol.dispose]: () => handle.release(),
        };
        this.#finalizer?.register(handle, release, state);
        return handle;
    }
    #revoke(key, shared) {
        this.#urls.delete(key);
        shared.unpin();
        try {
            URL.revokeObjectURL(shared.url);
        }
        catch {
            // Revocation is best effort.
        }
    }
    /** Revokes the body's URL; its handles become no-ops. */
    revoke(groupId, hash) {
        const key = `${groupId}:${hash}`;
        this.#deleted(key);
        const shared = this.#urls.get(key);
        if (shared)
            this.#revoke(key, shared);
    }
    /** Revokes every URL of one group, or of all groups. */
    revokeAll(groupId) {
        if (groupId === undefined)
            this.#allDeletions++;
        else
            this.#deleted(groupId);
        for (const [key, shared] of [...this.#urls])
            if (groupId === undefined || key.startsWith(`${groupId}:`))
                this.#revoke(key, shared);
    }
    /** Revokes every URL and refuses new ones. */
    dispose() {
        this.#disposed = true;
        this.revokeAll();
    }
}
