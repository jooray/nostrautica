/** @module @category Client - Group Media */
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import { decryptMediaFileWithKeys, getMediaAttachmentOutcomes, } from "../core/media.js";
import { fetchMediaAttachment, prepareMediaMessage, } from "./group/media-transfer.js";
import { isExpired } from "./storage/database/query.js";
import { mediaFileKeys, mediaReferencesOf } from "./storage/media-secrets.js";
import { observableMessages } from "./storage/database/observable-messages.js";
import { objectUrlsSupported, } from "./media/object-urls.js";
import { sweepMediaCache } from "./media/sweep.js";
import { logger } from "../utils/debug.js";
const log = logger.extend("media");
/** Thrown by {@link MediaManager.download} when an attachment cannot be read. */
export class MediaUnavailableError extends Error {
    reason;
    constructor(reason, message) {
        super(message);
        this.reason = reason;
        this.name = "MediaUnavailableError";
    }
}
/** ChaCha20-Poly1305 tag of an encrypted blob. */
const MEDIA_TAG_BYTES = 16;
const hex = (groupId) => typeof groupId === "string" ? groupId.toLowerCase() : bytesToHex(groupId);
/**
 * Encrypted-media operations for the client's groups, bound to one blob
 * transport (by default Blossom, authorized by the client's signer) and one
 * media cache. Attachments are addressed by message id and attachment index.
 *
 * Downloaded and sent media is kept in the cache (`mediaCache`, in memory by
 * default) for as long as its message is stored: when a message expires, is
 * deleted or its group is left, its cached media is deleted too. Nothing is
 * downloaded automatically.
 */
export class MediaManager {
    #groups;
    #store;
    /** The blob transport every operation uses. */
    transport;
    /** Where decrypted media is cached. */
    cache;
    /** Resolves once the start-up sweep has run; never rejects. */
    #ready;
    #attached = new Map();
    #inFlight = new Map();
    #disposed = false;
    constructor(options) {
        this.#groups = options.groups;
        this.#store = options.groups.mediaStore;
        this.cache = this.#store.backend;
        this.transport = options.transport;
        // Crash recovery: media removed with its message but still cached is
        // deleted before the cache serves anything.
        this.#ready = this.#sweep().then(() => undefined, (error) => log("start-up media cache sweep failed: %O", error));
        this.#groups.on("updated", this.#onGroups);
        this.#onGroups(this.#groups.loaded);
    }
    /** Whether {@link objectUrl} works in this runtime. */
    get objectUrlsSupported() {
        return objectUrlsSupported();
    }
    /** Detaches from groups and revokes every object URL. Idempotent. */
    dispose() {
        if (this.#disposed)
            return;
        this.#disposed = true;
        this.#groups.off("updated", this.#onGroups);
        for (const detach of [...this.#attached.values()])
            detach();
        for (const fetch of this.#inFlight.values())
            fetch.controller.abort();
        this.#inFlight.clear();
        this.#store.dispose();
    }
    #onGroups = (groups) => {
        for (const group of groups)
            this.#attach(group);
    };
    /**
     * Deletes cached media with its messages, and sweeps the group's cache on
     * every open (each new group instance).
     */
    #attach(group) {
        if (this.#disposed || this.#attached.has(group))
            return;
        if (group.disposedSignal.aborted)
            return;
        const subscription = observableMessages(group.database).removed.subscribe((rumor) => void this.#onRemoved(group, rumor));
        const detach = () => {
            subscription.unsubscribe();
            group.off("disposed", detach);
            this.#attached.delete(group);
        };
        group.on("disposed", detach);
        this.#attached.set(group, detach);
        // Every new instance is swept: loading it (expiry, fork switches during
        // activation) may have removed messages before this subscription.
        void this.#ready
            .then(() => this.#sweep(group.idStr))
            .catch((error) => log("media cache sweep of %s failed: %O", group.idStr, error));
    }
    /** Deletes the bodies of a removed message no other message references. */
    async #onRemoved(group, rumor) {
        for (const { ciphertextSha256: hash } of mediaReferencesOf(rumor.tags)) {
            try {
                // Let a download in flight for the body store it first, then decide.
                await this.#inFlight
                    .get(`${group.idStr}:${hash}`)
                    ?.promise.catch(() => undefined);
                const refs = await group.database.mediaSecretRefs.byCiphertext(hash);
                if (!refs.length)
                    await this.#store.delete(group.idStr, hash);
            }
            catch (error) {
                // A dropped database is cleared by destroy, or by the next sweep.
                log("deleting removed media failed: %O", error);
            }
        }
    }
    async #group(groupId) {
        const group = await this.#groups.get(groupId);
        this.#attach(group);
        return group;
    }
    /** The attachment at an address, or the reason it is unavailable. */
    async #resolve(group, messageId, attachmentIndex) {
        const row = await group.database.messages.get(messageId);
        if (!row || isExpired(row))
            throw new MediaUnavailableError("not-found", `Message ${messageId} not found`);
        const outcome = getMediaAttachmentOutcomes(row.tags).find((o) => o.attachmentIndex === attachmentIndex);
        if (!outcome)
            throw new MediaUnavailableError("not-found", `Message ${messageId} has no attachment ${attachmentIndex}`);
        if (outcome.kind === "rejected")
            throw new MediaUnavailableError("invalid", `Attachment ${attachmentIndex} is invalid: ${outcome.rejection.kind}`);
        return { messageId, attachmentIndex, attachment: outcome.attachment };
    }
    /** Like {@link #resolve}, but undefined for an unavailable attachment. */
    async #find(groupId, messageId, attachmentIndex) {
        const group = await this.#group(groupId);
        try {
            const item = await this.#resolve(group, messageId, attachmentIndex);
            await this.#ready;
            return { group, item };
        }
        catch (error) {
            if (error instanceof MediaUnavailableError)
                return undefined;
            throw error;
        }
    }
    /**
     * Encrypts and uploads every file to each of the group's media endpoints,
     * then sends one kind-9 message carrying them in order. Throws
     * `StaleMediaPreparationError` if the group changed during upload; call
     * again to re-encrypt. The sent files are cached unless `cache` is false.
     */
    async send(groupId, files, options = {}) {
        const { cache = true, ...transfer } = options;
        const group = await this.#group(groupId);
        const blobs = files.map(({ data, ...metadata }) => ({
            blob: data instanceof Blob
                ? data
                : new Blob([data], {
                    type: metadata.type ?? "",
                }),
            metadata,
        }));
        const prepared = await prepareMediaMessage(group, blobs, {
            ...transfer,
            transport: this.transport,
        });
        const results = await this.#groups.send(groupId, prepared.intent);
        if (cache)
            await this.#cacheSent(group, blobs, prepared.attachments);
        return {
            messageId: prepared.rumor.id,
            attachments: prepared.attachments,
            results,
        };
    }
    /** Caches the plaintext of sent files whose message is stored. */
    async #cacheSent(group, files, attachments) {
        await this.#ready;
        for (const [index, attachment] of attachments.entries()) {
            let body;
            try {
                body = new Uint8Array(await files[index].blob.arrayBuffer());
                if (bytesToHex(sha256(body)) !== attachment.plaintextSha256)
                    continue;
                await this.#storeBody(group, attachment, body);
            }
            catch (error) {
                log("caching a sent attachment failed: %O", error);
            }
            finally {
                body?.fill(0);
            }
        }
    }
    /**
     * Stores a verified body, then deletes it again if no stored message
     * references it any more (it was removed meanwhile).
     */
    async #storeBody(group, attachment, body) {
        const hash = attachment.ciphertextSha256;
        if (!(await this.#store.write(group.idStr, hash, "attachment", body, attachment.plaintextSha256)))
            return "failed";
        let referenced;
        try {
            referenced =
                (await group.database.mediaSecretRefs.byCiphertext(hash)).length > 0;
        }
        catch (error) {
            // Unconfirmed (e.g. the group was destroyed meanwhile): do not keep it.
            await this.#store.delete(group.idStr, hash).catch(() => undefined);
            throw error;
        }
        if (referenced)
            return "cached";
        await this.#store.delete(group.idStr, hash);
        return "unreferenced";
    }
    /**
     * Lists every attachment in the group's stored messages of any kind (chat
     * messages, reactions, comments, …), newest message first and in tag order
     * within a message. Pass `kinds`, `limit`, `since` or `until` to bound
     * which messages are read.
     */
    async list(groupId, options = {}) {
        const group = await this.#group(groupId);
        const rows = await group.database.messages.query({
            ...(options.kinds !== undefined ? { kinds: options.kinds } : {}),
            ...(options.limit !== undefined ? { limit: options.limit } : {}),
            ...(options.since !== undefined ? { since: options.since } : {}),
            ...(options.until !== undefined ? { until: options.until } : {}),
        });
        await this.#ready;
        const cached = new Map((await this.#store.list(group.idStr))
            .filter((entry) => entry.kind === "attachment")
            .map((entry) => [entry.hash, entry]));
        const items = [];
        for (const row of rows) {
            if (!row.tags.some((tag) => tag[0] === "imeta"))
                continue;
            const outcomes = getMediaAttachmentOutcomes(row.tags);
            const refs = outcomes.some((o) => o.kind === "accepted")
                ? await group.database.mediaSecretRefs.byRumor(row.id)
                : [];
            // A message stored before keys were kept is referenced on download
            // while its state is still retained.
            let retained;
            for (const outcome of outcomes) {
                const base = {
                    messageId: row.id,
                    attachmentIndex: outcome.attachmentIndex,
                    kind: row.kind,
                    sender: row.pubkey,
                    createdAt: row.createdAt,
                    caption: row.content,
                };
                if (outcome.kind === "rejected") {
                    items.push({
                        ...base,
                        outcome: "invalid",
                        cached: false,
                        rejection: outcome.rejection.kind,
                    });
                    continue;
                }
                const { attachment } = outcome;
                const referenced = refs.some((ref) => ref.attachmentIndex === outcome.attachmentIndex &&
                    ref.ciphertextSha256 === attachment.ciphertextSha256);
                if (!referenced)
                    retained ??= await group.session.canReferenceMediaForRumor(row.id);
                const entry = cached.get(attachment.ciphertextSha256);
                items.push({
                    ...base,
                    outcome: referenced || retained ? "ok" : "key-unavailable",
                    cached: entry !== undefined,
                    ...(entry ? { size: entry.size } : {}),
                    filename: attachment.filename,
                    mediaType: attachment.mediaType,
                    plaintextSha256: attachment.plaintextSha256,
                    ciphertextSha256: attachment.ciphertextSha256,
                    ...(attachment.dim !== undefined ? { dim: attachment.dim } : {}),
                });
            }
        }
        return items;
    }
    /**
     * Returns one attachment of a stored message of any kind: from the cache
     * when it holds a verified copy, else downloaded (trying its locators, then
     * the group's current endpoints), decrypted, verified and cached (unless
     * `cache` is false). The key comes from the media secret the group keeps
     * for as long as the message is stored. Concurrent downloads of one body
     * share a transfer. Works in removed and disbanded groups.
     *
     * Throws {@link MediaUnavailableError} when the message or attachment is
     * missing or invalid, or no key is held for it; transfer and decryption
     * errors propagate.
     */
    async download(groupId, messageId, attachmentIndex = 0, options = {}) {
        const group = await this.#group(groupId);
        const item = await this.#resolve(group, messageId, attachmentIndex);
        await this.#ready;
        const { attachment } = item;
        // Same limit checks as a transfer, so a hit and a miss agree.
        const { maxBytes, timeoutMs } = options;
        if ((maxBytes !== undefined &&
            (!Number.isSafeInteger(maxBytes) || maxBytes <= MEDIA_TAG_BYTES)) ||
            (timeoutMs !== undefined &&
                (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0)))
            throw new Error("Invalid media transfer limits");
        const cached = await this.#store.read(group.idStr, attachment.ciphertextSha256, attachment.plaintextSha256);
        if (cached) {
            // A hit obeys the caller's limit as a transfer would (the encrypted
            // blob is 16 bytes longer than its plaintext).
            if (maxBytes !== undefined &&
                cached.length + MEDIA_TAG_BYTES > maxBytes) {
                cached.fill(0);
                throw new Error("Media download exceeds byte limit");
            }
            return { ...item, data: cached, size: cached.length, source: "cache" };
        }
        const data = await this.#download(group, item, options);
        return { ...item, data, size: data.length, source: "network" };
    }
    /** Joins or starts the shared network download of one body. */
    async #download(group, item, options) {
        const { cache = true, signal, ...transfer } = options;
        signal?.throwIfAborted();
        const key = `${group.idStr}:${item.attachment.ciphertextSha256}`;
        let shared = this.#inFlight.get(key);
        if (!shared) {
            const controller = new AbortController();
            const started = {
                controller,
                waiters: 0,
                cache,
                promise: Promise.resolve().then(async () => {
                    const data = await this.#fetch(group, item, {
                        ...transfer,
                        signal: controller.signal,
                    });
                    if (started.cache &&
                        (await this.#storeBody(group, item.attachment, data)) ===
                            "unreferenced") {
                        data.fill(0);
                        throw new MediaUnavailableError("not-found", `Message ${item.messageId} was removed during download`);
                    }
                    started.data = data;
                    // Every waiter left meanwhile: nobody takes a copy.
                    if (started.waiters === 0)
                        data.fill(0);
                    return data;
                }),
            };
            shared = started;
            this.#inFlight.set(key, shared);
            void shared.promise
                .catch(() => undefined)
                .finally(() => {
                if (this.#inFlight.get(key) === started)
                    this.#inFlight.delete(key);
            });
        }
        const joined = shared;
        joined.cache ||= cache;
        joined.waiters++;
        let left = false;
        let abort;
        const aborted = new Promise((_, reject) => {
            abort = () => reject(signal.reason);
        });
        const leave = () => {
            if (left)
                return;
            left = true;
            signal?.removeEventListener("abort", abort);
            if (--joined.waiters > 0)
                return;
            // The last waiter has its copy: wipe the shared plaintext.
            if (joined.data) {
                if (this.#inFlight.get(key) === joined)
                    this.#inFlight.delete(key);
                joined.data.fill(0);
                return;
            }
            // The last waiter left before completion: stop the transfer.
            if (this.#inFlight.get(key) === joined)
                this.#inFlight.delete(key);
            joined.controller.abort();
        };
        signal?.addEventListener("abort", abort, { once: true });
        try {
            const data = await (signal
                ? Promise.race([joined.promise, aborted])
                : joined.promise);
            // A joined transfer ran under the starter's limits: apply this
            // caller's own byte limit (the encrypted blob is 16 bytes longer).
            if (transfer.maxBytes !== undefined &&
                data.length + MEDIA_TAG_BYTES > transfer.maxBytes)
                throw new Error("Media download exceeds byte limit");
            return data.slice();
        }
        finally {
            leave();
        }
    }
    /** Fetches and decrypts one attachment with its retained file keys. */
    async #fetch(group, item, options) {
        const keys = await this.#fileKeys(group, item.messageId, item);
        if (!keys.length)
            throw new MediaUnavailableError("key-unavailable", "The group holds no key for this attachment");
        try {
            const { data } = await fetchMediaAttachment(group, item.attachment, (data) => ({
                data: decryptMediaFileWithKeys(data, keys, item.attachment),
                attachment: item.attachment,
            }), { ...options, transport: this.transport });
            return data;
        }
        finally {
            for (const key of keys)
                key.fill(0);
        }
    }
    /**
     * File keys from the retained media secrets the message references. A
     * message stored without a reference is referenced first if its state is
     * still retained.
     */
    async #fileKeys(group, messageId, outcome) {
        const lookup = () => mediaFileKeys(group.database, messageId, outcome.attachmentIndex, outcome.attachment);
        const keys = await lookup();
        if (keys.length)
            return keys;
        if (!(await group.session.referenceMediaForRumor(messageId)))
            return [];
        return lookup();
    }
    // -------------------------------------------------------------------------
    // Cache-only reads: never contact the network.
    // -------------------------------------------------------------------------
    /**
     * The cached attachment, verified against its message's plaintext hash
     * unless `verify` is false; undefined when it is not cached or its message
     * is not stored. A body that fails verification is deleted.
     */
    async get(groupId, messageId, attachmentIndex = 0, options = {}) {
        const found = await this.#find(groupId, messageId, attachmentIndex);
        if (!found)
            return undefined;
        const { group, item } = found;
        const data = await this.#store.read(group.idStr, item.attachment.ciphertextSha256, item.attachment.plaintextSha256, options.verify ?? true);
        return data ? { ...item, data, size: data.length } : undefined;
    }
    /** The cached attachment as a verified `Blob` typed with its media type. */
    async getBlob(groupId, messageId, attachmentIndex = 0) {
        const result = await this.get(groupId, messageId, attachmentIndex);
        return result
            ? new Blob([result.data], {
                type: result.attachment.mediaType,
            })
            : undefined;
    }
    /**
     * The cached attachment as a stream. Not verified: the backend is trusted
     * (an encrypting backend authenticates each segment).
     */
    async getStream(groupId, messageId, attachmentIndex = 0) {
        const found = await this.#find(groupId, messageId, attachmentIndex);
        if (!found)
            return undefined;
        return this.#store.stream(found.group.idStr, found.item.attachment.ciphertextSha256);
    }
    /**
     * A browser object URL for the cached attachment; undefined when it is not
     * cached. Every call returns its own handle for one shared URL per body;
     * release it when the view goes away. The URL is revoked when the last
     * handle is released, when the body is deleted (message removed, `delete`,
     * `clear`, `evict()`, sweep) and on `client.dispose()`. A live URL keeps the
     * memory cache from evicting the body.
     *
     * Throws where `URL.createObjectURL` is missing (see
     * {@link objectUrlsSupported}); use {@link get}, {@link getBlob} or
     * {@link getStream} there.
     */
    async objectUrl(groupId, messageId, attachmentIndex = 0) {
        if (!objectUrlsSupported())
            throw new Error("Object URLs are not supported in this runtime; use get(), getBlob() or getStream()");
        const found = await this.#find(groupId, messageId, attachmentIndex);
        if (!found)
            return undefined;
        const { group, item } = found;
        return this.#store.objectUrl(group.idStr, item.attachment.ciphertextSha256, () => this.getBlob(group.idStr, messageId, attachmentIndex));
    }
    /** Whether the attachment's body is cached (not verified). */
    async has(groupId, messageId, attachmentIndex = 0) {
        const found = await this.#find(groupId, messageId, attachmentIndex);
        if (!found)
            return false;
        return ((await this.#store.entry(found.group.idStr, found.item.attachment.ciphertextSha256)) !== undefined);
    }
    // -------------------------------------------------------------------------
    // Cache management
    // -------------------------------------------------------------------------
    /**
     * Drops the attachment's cached body only; the message and its key stay,
     * so it can be downloaded again.
     */
    async delete(groupId, messageId, attachmentIndex = 0) {
        const found = await this.#find(groupId, messageId, attachmentIndex);
        if (found)
            await this.#store.delete(found.group.idStr, found.item.attachment.ciphertextSha256);
    }
    /** Deletes the cached media of one group, or of every group. */
    async clear(groupId) {
        await this.#ready;
        await this.#store.clear(groupId === undefined ? undefined : hex(groupId));
    }
    /** Entries and plaintext bytes cached for one group, or for all. */
    async usage(groupId) {
        await this.#ready;
        const usage = {
            entries: 0,
            bytes: 0,
            byKind: {
                attachment: { entries: 0, bytes: 0 },
                "group-image": { entries: 0, bytes: 0 },
            },
        };
        for (const entry of await this.#store.list(groupId === undefined ? undefined : hex(groupId))) {
            usage.entries++;
            usage.bytes += entry.size;
            const kind = usage.byKind[entry.kind];
            if (!kind)
                continue;
            kind.entries++;
            kind.bytes += entry.size;
        }
        return usage;
    }
    /**
     * Evicts cached attachments (never group images, nor bodies with a live
     * object URL): those not read within `olderThan` milliseconds, then the
     * least recently used until at most `maxBytes` remain, plus whatever
     * `select` picks. Evicted media can be downloaded again.
     */
    async evict(policy) {
        await this.#ready;
        let entries = (await this.#store.list())
            .filter((entry) => entry.kind === "attachment" &&
            !this.#store.urls.has(entry.groupId, entry.hash))
            .sort((a, b) => a.lastAccessedAt - b.lastAccessedAt);
        const victims = [];
        const take = (chosen) => {
            for (const victim of chosen) {
                const index = entries.findIndex((e) => e.groupId === victim.groupId && e.hash === victim.hash);
                if (index < 0)
                    continue;
                victims.push(entries[index]);
                entries = entries.filter((_, i) => i !== index);
            }
        };
        if (policy.olderThan !== undefined) {
            const cutoff = Date.now() - policy.olderThan;
            take(entries.filter((entry) => entry.lastAccessedAt < cutoff));
        }
        if (policy.maxBytes !== undefined) {
            let bytes = entries.reduce((sum, entry) => sum + entry.size, 0);
            const chosen = [];
            for (const entry of entries) {
                if (bytes <= policy.maxBytes)
                    break;
                chosen.push(entry);
                bytes -= entry.size;
            }
            take(chosen);
        }
        if (policy.select)
            take(policy.select(entries.map((e) => ({ ...e }))));
        let bytes = 0;
        for (const victim of victims) {
            await this.#store.delete(victim.groupId, victim.hash);
            bytes += victim.size;
        }
        return { removed: victims.length, bytes };
    }
    /**
     * Deletes cached media no stored message or current group image needs, and
     * the media of groups that were left or deleted. Runs on its own when the
     * client starts and when a group is first opened; call it to reconcile on
     * demand.
     */
    async sweep(groupId) {
        await this.#ready;
        return this.#sweep(groupId === undefined ? undefined : hex(groupId));
    }
    #sweep(groupId) {
        return sweepMediaCache({
            store: this.#store,
            database: this.#groups.database,
            loaded: (id) => this.#groups.loaded.find((group) => group.idStr === id),
            busy: (id, hash) => this.#inFlight.has(`${id}:${hash}`),
            ...(groupId !== undefined ? { groupId } : {}),
        });
    }
}
