/** @module @category Client - Group Media */
import { bytesToHex } from "@noble/hashes/utils.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { canonicalizeMimeType, decryptMediaFile, mediaSourceStateToken, deriveMediaEncryptionKey, encryptMediaFile, } from "../../core/media.js";
/**
 * Source-bound encrypted-media-v2 encryption and verified decryption.
 * Retained state is bounded by the existing session rollback policy.
 */
export class GroupMediaService {
    #assertOpen;
    #getState;
    #getCiphersuite;
    #getRetainedStates;
    #decryptingMedia = new Map();
    constructor(options) {
        this.#assertOpen = options.assertOpen;
        this.#getState = options.getState;
        this.#getCiphersuite = options.getCiphersuite;
        this.#getRetainedStates = options.getRetainedStates;
    }
    /**
     * Encrypts a blob for sharing in a group message. The returned attachment has
     * its hashes, nonce, media type, and filename set but no locators — the
     * caller uploads `encrypted` to a blob store, adds a {@link MediaAttachment}
     * locator, then serializes it with `encodeMediaImetaTag`.
     */
    async encryptMedia(blob, metadata) {
        this.#assertOpen?.();
        const sourceState = this.#getState();
        const expectedParent = mediaSourceStateToken(sourceState);
        const mimeType = metadata.type ?? blob.type;
        if (!mimeType) {
            throw new Error("encryptMedia: MIME type is required — pass metadata.type or ensure blob.type is set");
        }
        const plaintext = new Uint8Array(await blob.arrayBuffer());
        const fields = {
            plaintextSha256: bytesToHex(sha256(plaintext)),
            mediaType: canonicalizeMimeType(mimeType),
            filename: metadata.filename,
            ...(metadata.dim !== undefined ? { dim: metadata.dim } : {}),
            ...(metadata.thumbhash !== undefined
                ? { thumbhash: metadata.thumbhash }
                : {}),
        };
        const fileKey = await deriveMediaEncryptionKey(sourceState, this.#getCiphersuite(), fields);
        this.#assertOpen?.();
        return { ...encryptMediaFile(plaintext, fileKey, fields), expectedParent };
    }
    /**
     * Decrypt using the sourceParent supplied on the accepted application-message
     * result. Omission selects the current state only. Missing retained material
     * makes the attachment unavailable; it does not invalidate its message.
     * Decrypts and verifies; caches nothing. `client.media.download()` uses the
     * media secrets kept for each stored message instead of retained states.
     */
    async decryptMedia(encrypted, attachment, sourceParent = mediaSourceStateToken(this.#getState())) {
        this.#assertOpen?.();
        // Select the exact authenticated source, never probe unrelated epochs/forks.
        const state = [
            this.#getState(),
            ...(this.#getRetainedStates?.() ?? []),
        ].find((candidate) => mediaSourceStateToken(candidate) === sourceParent);
        if (!state)
            throw new Error("Media source material is no longer retained");
        // Concurrent identical decrypts share one promise.
        const identity = JSON.stringify([
            sourceParent,
            attachment.version,
            attachment.ciphertextSha256,
            attachment.plaintextSha256,
            attachment.nonce,
            attachment.mediaType,
            attachment.filename,
            bytesToHex(sha256(encrypted)),
        ]);
        const inFlight = this.#decryptingMedia.get(identity);
        if (inFlight)
            return inFlight;
        const decryptPromise = (async () => {
            const fileKey = await deriveMediaEncryptionKey(state, this.#getCiphersuite(), attachment);
            const plaintext = decryptMediaFile(encrypted, fileKey, attachment);
            this.#assertOpen?.();
            return { data: plaintext, attachment };
        })();
        this.#decryptingMedia.set(identity, decryptPromise);
        try {
            return await decryptPromise;
        }
        finally {
            this.#decryptingMedia.delete(identity);
        }
    }
}
