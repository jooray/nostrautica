/**
 * A database capability owned by exactly one cryptographic session. Revoking
 * it fences even writes already queued in the adapter, not just new callers.
 */
export class SessionDatabase {
    #target;
    #paused = false;
    #revoked = false;
    #writes = new Set();
    database;
    constructor(target) {
        this.#target = target;
        const table = (key) => new Proxy({}, {
            get: (_object, method) => {
                const source = this.#target[key];
                const value = Reflect.get(source, method);
                return typeof value === "function" ? value.bind(source) : value;
            },
        });
        this.database = {
            group: () => this.#target.group(),
            publication: () => this.#target.publication(),
            history: table("history"),
            disbandCandidates: table("disbandCandidates"),
            wrappers: table("wrappers"),
            effects: table("effects"),
            backfill: table("backfill"),
            messages: table("messages"),
            messageRetention: table("messageRetention"),
            deliveries: table("deliveries"),
            mediaSecrets: table("mediaSecrets"),
            mediaSecretRefs: table("mediaSecretRefs"),
            transaction: (operation) => {
                this.assertOpen();
                const write = this.#target.transaction(async (tx) => {
                    this.assertOpen();
                    const result = await operation(tx);
                    // A pause during an admitted transaction rolls the whole thing back.
                    this.assertOpen();
                    return result;
                });
                this.#writes.add(write);
                void write.finally(() => this.#writes.delete(write)).catch(() => { });
                return write;
            },
            // The facade, not a retired session, owns the actual connection.
            close: async () => { },
        };
    }
    assertOpen() {
        if (this.#paused || this.#revoked)
            throw new Error("Group session replacement in progress or completed");
    }
    /** Track an additional asynchronous operation under this session's admission fence. */
    async run(operation) {
        this.assertOpen();
        const write = operation();
        this.#writes.add(write);
        try {
            return await write;
        }
        finally {
            this.#writes.delete(write);
        }
    }
    async pause() {
        this.#paused = true;
        await Promise.allSettled([...this.#writes]);
    }
    resume() {
        if (!this.#revoked)
            this.#paused = false;
    }
    revoke() {
        this.#revoked = true;
    }
    /** Switch a fully staged session to the atomically installed database. */
    activate(target) {
        this.#target = target;
    }
}
