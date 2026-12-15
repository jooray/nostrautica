/** @module @category Client - Media Cache */
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import { logger } from "../../utils/debug.js";
import { assertMediaCacheKey, } from "./media-cache.js";
import { ObjectUrls } from "./object-urls.js";
const log = logger.extend("media-cache");
/**
 * The client's media cache: one backend plus the object URLs handed out for
 * its bodies, shared by `client.media` and every group's image service.
 * Validates keys, verifies reads, treats failed writes as "not cached" and
 * revokes a body's object URLs whenever the body is deleted.
 *
 * @internal
 */
export class MediaCacheStore {
    backend;
    urls = new ObjectUrls();
    constructor(backend) {
        this.backend = backend;
    }
    /**
     * The body, verified against `plaintextSha256` unless `verify` is false. A
     * body that does not match is deleted and reads as a miss; so does a
     * backend read error.
     */
    async read(groupId, hash, plaintextSha256, verify = true) {
        assertMediaCacheKey(groupId, hash);
        let body;
        try {
            body = await this.backend.get(groupId, hash);
        }
        catch (error) {
            log("cache read failed: %O", error);
            return undefined;
        }
        if (!body)
            return undefined;
        const expected = plaintextSha256.toLowerCase();
        if (verify && bytesToHex(sha256(body)) !== expected) {
            body.fill(0);
            // Delete only a body that no longer matches what it was stored as
            // (corruption). Another message claiming the same ciphertext with a
            // different plaintext hash just misses: it must not evict a valid body.
            const entry = await this.entry(groupId, hash).catch(() => undefined);
            if (!entry || entry.plaintextSha256 === expected) {
                log("cached body %s failed verification; deleting it", hash);
                await this.delete(groupId, hash).catch((error) => log("deleting a corrupt body failed: %O", error));
            }
            return undefined;
        }
        void this.backend.touch?.(groupId, hash, Date.now()).catch(() => undefined);
        return body;
    }
    /** The body as a stream, unverified. */
    async stream(groupId, hash) {
        assertMediaCacheKey(groupId, hash);
        try {
            if (this.backend.getStream)
                return await this.backend.getStream(groupId, hash);
            const body = await this.backend.get(groupId, hash);
            if (!body)
                return undefined;
            return new ReadableStream({
                start(controller) {
                    controller.enqueue(body);
                    controller.close();
                },
            });
        }
        catch (error) {
            log("cache stream failed: %O", error);
            return undefined;
        }
    }
    /** Stores a verified plaintext body. Returns false when it was not stored. */
    async write(groupId, hash, kind, body, plaintextSha256 = bytesToHex(sha256(body))) {
        assertMediaCacheKey(groupId, hash);
        try {
            await this.backend.put({
                groupId,
                hash,
                plaintextSha256: plaintextSha256.toLowerCase(),
                kind,
                size: body.length,
                storedAt: Date.now(),
            }, body);
            return true;
        }
        catch (error) {
            log("cache write failed; not cached: %O", error);
            return false;
        }
    }
    /** Metadata of one group's entries, or every entry. */
    async list(groupId) {
        if (groupId !== undefined)
            assertMediaCacheKey(groupId);
        return this.backend.list(groupId);
    }
    /** One entry's metadata. */
    async entry(groupId, hash) {
        return (await this.list(groupId)).find((entry) => entry.hash === hash);
    }
    /** Deletes a body and revokes its object URLs. */
    async delete(groupId, hash) {
        assertMediaCacheKey(groupId, hash);
        this.urls.revoke(groupId, hash);
        await this.backend.delete(groupId, hash);
    }
    /** Deletes one group's bodies, or all, and revokes their object URLs. */
    async clear(groupId) {
        if (groupId !== undefined)
            assertMediaCacheKey(groupId);
        this.urls.revokeAll(groupId);
        await this.backend.clear(groupId);
    }
    /** A shared object URL for a cached body; undefined when not cached. */
    objectUrl(groupId, hash, blob) {
        assertMediaCacheKey(groupId, hash);
        const pin = this.backend.pin?.bind(this.backend);
        return this.urls.acquire(groupId, hash, blob, pin ? () => pin(groupId, hash) : undefined);
    }
    /** Revokes every object URL (client disposal). */
    dispose() {
        this.urls.dispose();
    }
}
