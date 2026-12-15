import type { CiphersuiteImpl, ClientState } from "../../vendor/ts-mls/index.js";
import { type MediaAttachment } from "../../core/media.js";
export type EncryptMediaMetadata = {
    filename: string;
    /** MIME type; falls back to `blob.type` when omitted. */
    type?: string;
    /** Optional `<width>x<height>` render hint. */
    dim?: string;
    /** Optional thumbhash preview value. */
    thumbhash?: string;
};
/** A decrypted encrypted-media-v2 attachment. */
export type DecryptedMedia = {
    /** Plaintext (decrypted) file bytes. */
    data: Uint8Array;
    /** The full encrypted-media-v2 attachment metadata associated with this blob. */
    attachment: MediaAttachment;
};
export type GroupMediaServiceOptions = {
    getState: () => ClientState;
    getCiphersuite: () => CiphersuiteImpl;
    assertOpen?: () => void;
    /**
     * The still-retained canonical states, used to decrypt
     * media from an epoch older than the current tip. Optional — when omitted,
     * decryption uses only the current epoch's key. See
     * {@link GroupMediaService.decryptMedia}.
     */
    getRetainedStates?: () => Iterable<ClientState>;
};
/**
 * Source-bound encrypted-media-v2 encryption and verified decryption.
 * Retained state is bounded by the existing session rollback policy.
 */
export declare class GroupMediaService {
    #private;
    constructor(options: GroupMediaServiceOptions);
    /**
     * Encrypts a blob for sharing in a group message. The returned attachment has
     * its hashes, nonce, media type, and filename set but no locators — the
     * caller uploads `encrypted` to a blob store, adds a {@link MediaAttachment}
     * locator, then serializes it with `encodeMediaImetaTag`.
     */
    encryptMedia(blob: Blob, metadata: EncryptMediaMetadata): Promise<{
        encrypted: Uint8Array;
        attachment: MediaAttachment;
        expectedParent: string;
    }>;
    /**
     * Decrypt using the sourceParent supplied on the accepted application-message
     * result. Omission selects the current state only. Missing retained material
     * makes the attachment unavailable; it does not invalidate its message.
     * Decrypts and verifies; caches nothing. `client.media.download()` uses the
     * media secrets kept for each stored message instead of retained states.
     */
    decryptMedia(encrypted: Uint8Array, attachment: MediaAttachment, sourceParent?: string): Promise<DecryptedMedia>;
}
