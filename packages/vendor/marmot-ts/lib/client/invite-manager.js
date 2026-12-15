/** @module @category Client - Invite Manager */
import { watchCurrent } from "../utils/watch-current.js";
import { unlockGiftWrap } from "applesauce-common/helpers/gift-wrap";
import { kinds, } from "applesauce-core/helpers/event";
import { EventEmitter } from "eventemitter3";
import { WELCOME_EVENT_KIND } from "../core/protocol.js";
import { getWelcome } from "../core/welcome.js";
import { logger } from "../utils/debug.js";
import { getSingletonTagValue } from "../utils/tag-cardinality.js";
import { defaultVerifyEvent, safeVerifyEvent, } from "./verify.js";
function isGiftWrap(event) {
    return event.kind === kinds.GiftWrap;
}
/**
 * InviteManager orchestrates the lifecycle of reading Welcome invites.
 *
 * It takes gift-wrapped events from the app, handles decryption/parsing,
 * persists invites to storage, and provides interfaces for consumption.
 *
 * The app is responsible for:
 * - Syncing events from relays
 * - Passing gift wrap events (kind 1059) to ingestEvent()
 * - Calling decryptGiftWraps() to decrypt (triggers nip-44 decryption prompts)
 * - Reading unread invites via getUnread(), watchUnread(), or event listeners
 * - Marking invites as read after processing
 *
 * State lifecycle:
 * 1. RECEIVED: Gift wrap ingested, stored, awaiting decryption
 * 2. UNREAD: Decrypted and parsed, ready for app consumption
 * 3. SEEN: Event ID tracked to prevent re-processing
 * 4. (DELETED): Read invites are removed from storage
 *
 * Storage layout (account `invites` table):
 * - `received` rows (gift wrap id) hold gift wraps and retry/transition state
 * - `unread` rows (rumor id) hold decrypted welcome rumors
 * - `seen` rows (gift wrap id) are tombstones left once a gift wrap is done;
 *   any row for a gift wrap id marks it seen (deduplication)
 */
export class InviteManager extends EventEmitter {
    signer;
    database;
    received;
    unread;
    network;
    // Snapshot invalidation is separate from the public, non-replayed delivery event.
    unreadRecovery = new EventEmitter();
    // Serialize transitions and reads' acknowledgement within this manager. The
    // store interface has no compare-and-swap; sharing a store between managers
    // still requires external serialization.
    processing = Promise.resolve();
    /** The injectable event verifier gating the 1059 outer event (SEC-01). */
    #verifyEvent;
    #log = logger.extend("InviteManager");
    constructor(options) {
        super();
        this.signer = options.signer;
        this.database = options.database;
        this.received = new InviteRecords(options.database, "received", (id, record) => ({
            id,
            state: "received",
            receivedAt: record.giftwrap.created_at,
            giftwrap: record.giftwrap,
            ...(record.rumor !== undefined
                ? { rumorId: record.rumor.id, rumor: record.rumor }
                : {}),
            ...(record.attempted !== undefined
                ? { attempted: record.attempted }
                : {}),
            ...(record.invalid !== undefined ? { invalid: record.invalid } : {}),
        }), (row) => row.giftwrap && isGiftWrap(row.giftwrap)
            ? {
                giftwrap: row.giftwrap,
                ...(row.attempted !== undefined
                    ? { attempted: row.attempted }
                    : {}),
                ...(row.rumor !== undefined ? { rumor: row.rumor } : {}),
                ...(row.invalid !== undefined ? { invalid: row.invalid } : {}),
            }
            : undefined);
        this.unread = new InviteRecords(options.database, "unread", (id, rumor) => ({
            id,
            state: "unread",
            rumorId: rumor.id,
            receivedAt: rumor.created_at,
            rumor,
        }), (row) => row.rumor);
        this.network = options.network;
        this.#verifyEvent = options.verifyEvent ?? defaultVerifyEvent;
    }
    /**
     * Subscribes for gift-wrapped invites (kind 1059) addressed to this account on
     * the given relays — the inbound counterpart the app would otherwise hand-wire.
     * Each new gift wrap is {@link ingestEvent | ingested} (de-duplicated) and then
     * {@link decryptGiftWraps | decrypted}, so `watchUnread` / the `decrypted` event
     * update on their own. Previously unattempted gift wraps are tried once on
     * start. Failed/interrupted attempts require an explicit decrypt call, even
     * after reconnect or restart; journaled transitions resume without prompting.
     * Call `.unsubscribe()` on the result to stop listening.
     *
     * `relays` should be the account's advertised kind-10050 inbox relays — where
     * inviters deliver Welcomes. Subscribing elsewhere silently misses invites.
     */
    async listen(relays) {
        const pubkey = await this.signer.getPublicKey();
        const handle = async (event) => {
            try {
                const added = await this.ingestEvent(event);
                if (added)
                    await this.serialize(() => this.processGiftWrap(event.id, true));
            }
            catch (error) {
                const err = error instanceof Error ? error : new Error(String(error));
                this.emit("error", err, event.id);
            }
        };
        const sub = this.network
            .subscription(relays, { kinds: [kinds.GiftWrap], "#p": [pubkey] })
            .subscribe({ next: (event) => void handle(event) });
        // Decrypt anything already stored so the unread list is populated on start.
        void this.serialize(() => this.decryptStoredGiftWraps(true)).catch((err) => this.#log("startup decrypt failed: %O", err));
        return { unsubscribe: () => sub.unsubscribe() };
    }
    /**
     * Ingest a gift wrap event (kind 1059).
     *
     * The event is checked against the seen index for deduplication.
     * If new, it's stored in the 'received' state awaiting decryption.
     *
     * @param event - Gift wrap event (kind 1059)
     * @returns true if event was new and stored, false if already seen
     * @throws Error if event is not kind 1059
     */
    async ingestEvent(event) {
        if (!isGiftWrap(event)) {
            throw new Error(`Expected kind 1059 gift wrap, got kind ${event.kind}`);
        }
        // Trust boundary (SEC-01): verify the OUTER kind-1059 event before it is
        // stored or decrypted. `unlockGiftWrap` (called later, in
        // decryptGiftWrap) only verifies the inner seal — it never checks this
        // outer event's own id/signature, so this gate closes that gap.
        if (!safeVerifyEvent(this.#verifyEvent, event)) {
            this.emit("rejected", event, "invalid-signature");
            return false;
        }
        // Trust boundary (WIRE-02): the routing `p` tag must be a singleton
        // (#236 required-tag cardinality) before it is trusted or the event is
        // stored. Runs after the signature gate above (D-01 verify-before-trust).
        if (getSingletonTagValue(event, "p") === undefined) {
            this.emit("rejected", event, "tag-cardinality");
            return false;
        }
        if (await this.database.invites.get(event.id))
            return false;
        this.#log("ingesting gift wrap %s", event.id);
        // The received row is also the gift wrap's seen marker.
        await this.received.set(event.id, { giftwrap: event });
        this.emit("received", event);
        return true;
    }
    /**
     * Ingest multiple gift wrap events in batch.
     *
     * @param events - Array of gift wrap events
     * @returns Count of new events stored
     */
    async ingestEvents(events) {
        let newCount = 0;
        for (const event of events) {
            try {
                const isNew = await this.ingestEvent(event);
                if (isNew)
                    newCount++;
            }
            catch (error) {
                const err = error instanceof Error ? error : new Error(String(error));
                this.emit("error", err, event.id);
            }
        }
        return newCount;
    }
    /**
     * Process a single received (undecrypted) gift wrap by event ID.
     *
     * Attempts to decrypt and parse the specified event.
     * - On success: journals the validated rumor, persists unread, then retires received.
     * - Signer/cancellation/storage failures emit 'error' and retain the source.
     * - Invalid decrypted payloads are retired (or quarantined until cleanup succeeds).
     *
     * This is an explicit retry, which may prompt the signer again. A journaled
     * rumor is resumed without prompting or emitting a duplicate 'decrypted' event.
     *
     * @param eventId - The gift wrap event ID to decrypt, or the gift wrap event itself
     * @returns A newly persisted unread rumor, or null on failure/already delivered
     * @throws Error if an event ID is not found in received storage
     */
    async decryptGiftWrap(eventId) {
        return this.serialize(async () => {
            // Object input must use the same durable, verified lifecycle as ID input.
            if (typeof eventId !== "string")
                await this.ingestEvent(eventId);
            const id = typeof eventId === "string" ? eventId : eventId.id;
            return this.processGiftWrap(id, false, typeof eventId === "string");
        });
    }
    serialize(operation) {
        const result = this.processing.then(operation);
        this.processing = result.catch(() => undefined);
        return result;
    }
    async processGiftWrap(id, automatic, required = false) {
        const key = id;
        const stored = await this.received.get(key);
        if (!stored) {
            if (required)
                throw new Error(`Event ${id} not found in received store`);
            return null;
        }
        let entry = stored;
        const giftwrap = entry.giftwrap;
        const report = (error) => {
            const err = error instanceof Error ? error : new Error(String(error));
            this.emit("error", err, id);
        };
        try {
            if (entry.invalid) {
                await this.received.delete(key);
                return null;
            }
            if (!entry.rumor) {
                if (automatic && entry.attempted)
                    return null;
                // Persist BEFORE touching the signer. A restart/reconnect must not turn
                // a declined prompt (or an interrupted attempt) into an automatic loop.
                entry = { ...entry, attempted: true };
                await this.received.set(key, entry);
                let rumor;
                let signerFailed = false;
                const nip44 = this.signer.nip44;
                if (!nip44)
                    throw new Error("Signer does not support nip44 encryption");
                // Signers don't expose a common error taxonomy. Track the boundary,
                // not error strings: even malformed-ciphertext rejections are retained
                // for explicit retry, never automatically re-prompted.
                const signer = {
                    ...this.signer,
                    getPublicKey: () => this.signer.getPublicKey(),
                    signEvent: (event) => this.signer.signEvent(event),
                    nip44: {
                        encrypt: (pubkey, plaintext) => nip44.encrypt(pubkey, plaintext),
                        decrypt: async (pubkey, ciphertext) => {
                            try {
                                return await nip44.decrypt(pubkey, ciphertext);
                            }
                            catch (error) {
                                signerFailed = true;
                                throw error;
                            }
                        },
                    },
                };
                try {
                    rumor = await unlockGiftWrap(giftwrap, signer);
                    if (rumor.kind !== WELCOME_EVENT_KIND) {
                        throw new Error(`Expected kind ${WELCOME_EVENT_KIND} Welcome, got kind ${rumor.kind}`);
                    }
                    getWelcome(rumor);
                }
                catch (error) {
                    if (signerFailed)
                        throw error;
                    // Only failures AFTER successful signer calls are permanent payload
                    // errors. Persist quarantine before attempting destructive cleanup.
                    entry = { ...entry, invalid: true };
                    await this.received.set(key, entry);
                    report(error);
                    this.emit("processed", id);
                    await this.received.delete(key);
                    return null;
                }
                entry = { ...entry, rumor };
                await this.received.set(key, entry);
            }
            const rumor = entry.rumor;
            const existing = await this.unread.get(rumor.id);
            const isNew = !existing;
            if (isNew) {
                await this.unread.set(rumor.id, rumor);
                // Notify as soon as unread is durable, even if source cleanup fails.
                this.emit("decrypted", rumor);
            }
            else {
                // A previous write may have succeeded without acknowledging it. Refresh
                // active snapshots before cleanup, without replaying a delivery event.
                this.unreadRecovery.emit("changed");
            }
            try {
                await this.received.delete(key);
                this.emit("processed", giftwrap.id);
            }
            catch (error) {
                // Unread is already durable. Report cleanup separately without hiding
                // the successfully delivered invite from this call's result.
                report(error);
            }
            return isNew ? rumor : null;
        }
        catch (error) {
            report(error);
            return null;
        }
    }
    /**
     * Decrypts all received gift wraps.
     *
     * Attempts to decrypt and parse each received gift wrap.
     * - On success: moves to 'unread' state and emits 'decrypted'.
     * - On retryable failure: emits 'error' and retains received for explicit retry.
     *
     * This method prompts the user via signer for each decryption,
     * so it should be called deliberately by the app (not automatically).
     *
     * @returns Array of successfully decrypted welcome rumors
     */
    async decryptGiftWraps() {
        return this.serialize(() => this.decryptStoredGiftWraps(false));
    }
    async decryptStoredGiftWraps(automatic) {
        const receivedIds = await this.received.ids();
        const newInvites = [];
        for (const id of receivedIds) {
            try {
                const rumor = await this.processGiftWrap(id, automatic);
                if (rumor)
                    newInvites.push(rumor);
            }
            catch (error) {
                this.emit("error", error instanceof Error ? error : new Error(String(error)), id);
                continue;
            }
        }
        return newInvites;
    }
    /**
     * Get all unread invites.
     *
     * @returns Array of unread welcome rumors
     */
    async getUnread() {
        const invites = [];
        for (const id of await this.unread.ids()) {
            const rumor = await this.unread.get(id);
            if (rumor)
                invites.push(rumor);
        }
        return invites;
    }
    /**
     * Get all received (encrypted) invites.
     *
     * @returns Array of received invites awaiting decryption
     */
    async getReceived() {
        const invites = [];
        for (const id of await this.received.ids()) {
            const entry = await this.received.get(id);
            if (entry && !entry.invalid)
                invites.push(entry.giftwrap);
        }
        return invites;
    }
    /**
     * Mark an invite as read and remove it from storage.
     *
     * Emits 'inviteRead' event after removal.
     *
     * @param inviteId - The rumor ID (from the welcome rumor)
     */
    async markAsRead(inviteId) {
        return this.serialize(async () => {
            // A crash or failed source removal can leave both copies. Retire ALL
            // matching journals before acknowledging unread, or recovery could
            // resurrect an already-read invite. On failure unread remains available.
            for (const id of await this.received.ids()) {
                const entry = await this.received.get(id);
                if (entry?.rumor?.id === inviteId) {
                    await this.received.delete(id);
                    this.emit("processed", entry.giftwrap.id);
                }
            }
            await this.unread.delete(inviteId);
            this.emit("read", inviteId);
        });
    }
    /**
     * Watch for unread invites.
     *
     * Yields the current array of unread invites, then yields again
     * whenever the unread list changes or a recovery confirms persisted unread.
     *
     * This does NOT automatically mark invites as read - the app must
     * call markAsRead() after processing each invite.
     *
     * Pass an AbortSignal to stop watching. Abort, return, throw, and async
     * disposal release listeners and interrupt pending reads without another event.
     * Abandoned reads may finish internally; their results are ignored.
     */
    watchUnread(options = {}) {
        return watchCurrent({
            ...options,
            read: () => this.getUnread(),
            subscribe: (changed) => this.onUnreadChanged(changed),
        });
    }
    /**
     * Calls `changed` whenever the unread list may have changed.
     * Returns a function that removes the listeners.
     * @internal
     */
    onUnreadChanged(changed) {
        this.on("decrypted", changed);
        this.on("read", changed);
        this.unreadRecovery.on("changed", changed);
        return () => {
            this.off("decrypted", changed);
            this.off("read", changed);
            this.unreadRecovery.off("changed", changed);
        };
    }
    /**
     * Watch for received (encrypted) invites.
     *
     * Yields the current list of received gift wraps, then yields again
     * whenever the received list changes (via 'received' or 'processed' events).
     *
     * Pass an AbortSignal to stop watching. Abort, return, throw, and async
     * disposal release listeners and interrupt pending reads without another event.
     * Abandoned reads may finish internally; their results are ignored.
     */
    watchReceived(options = {}) {
        return watchCurrent({
            ...options,
            read: () => this.getReceived(),
            subscribe: (changed) => {
                this.on("received", changed);
                this.on("processed", changed);
                return () => {
                    this.off("received", changed);
                    this.off("processed", changed);
                };
            },
        });
    }
    /**
     * Clear all stored invites (received and unread).
     *
     * Note: This does NOT clear the seen index to maintain deduplication history.
     * If you need to clear seen events, use clearSeen() or create a fresh store.
     */
    async clear() {
        const received = await this.database.invites.byState("received");
        const unread = await this.database.invites.byState("unread");
        await this.database.transaction(async (tx) => {
            for (const row of received)
                await tx.invites.put(seenRow(row));
            for (const row of unread)
                await tx.invites.delete(row.id);
        });
    }
    /**
     * Clear the seen event IDs.
     * Warning: This will allow previously processed events to be re-ingested.
     */
    async clearSeen() {
        const seen = await this.database.invites.byState("seen");
        await this.database.transaction(async (tx) => {
            for (const row of seen)
                await tx.invites.delete(row.id);
        });
    }
}
/** The tombstone a finished gift wrap leaves so it is never re-ingested. */
function seenRow(row) {
    return { id: row.id, state: "seen", receivedAt: row.receivedAt };
}
/**
 * Typed records of one invite state. Deleting a `received` record leaves a
 * `seen` tombstone; deleting an `unread` record removes it.
 */
class InviteRecords {
    database;
    state;
    toRow;
    fromRow;
    constructor(database, state, toRow, fromRow) {
        this.database = database;
        this.state = state;
        this.toRow = toRow;
        this.fromRow = fromRow;
    }
    async get(id) {
        const row = await this.database.invites.get(id);
        return row?.state === this.state ? this.fromRow(row) : undefined;
    }
    async set(id, value) {
        const row = this.toRow(id, value);
        await this.database.transaction((tx) => tx.invites.put(row));
    }
    async delete(id) {
        await this.database.transaction(async (tx) => {
            const row = await tx.invites.get(id);
            if (row?.state !== this.state)
                return;
            if (this.state === "received")
                await tx.invites.put(seenRow(row));
            else
                await tx.invites.delete(id);
        });
    }
    async ids() {
        return (await this.database.invites.byState(this.state))
            .map((row) => row.id)
            .sort();
    }
}
