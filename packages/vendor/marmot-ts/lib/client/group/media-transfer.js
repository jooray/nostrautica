/** @module @category Client - Group Media */
import { BLOSSOM_LOCATOR_KIND_V2, } from "../../core/components/encrypted-media-v2.js";
import { encodeMediaImetaTag, parseMediaImetaTag, getMediaAttachments, resolveMediaFetchUrls, StaleMediaPreparationError, } from "../../core/media.js";
import { getEncryptedMediaPolicy } from "../../core/components/dictionary.js";
import { createChatRumor, createApplicationMessageIntent, } from "./application-message.js";
/**
 * Largest encrypted media blob uploaded or downloaded by default: 512 MiB,
 * matching MDK. The plaintext limit is 16 bytes less (the AEAD tag).
 */
export const MAX_MEDIA_BLOB_BYTES = 512 * 1024 * 1024;
/** ChaCha20-Poly1305 tag added to every encrypted blob. */
const MEDIA_TAG_BYTES = 16;
const MEDIA_TRANSFER_TIMEOUT_FLOOR_MS = 15 * 60 * 1000;
const MEDIA_TRANSFER_MIN_BYTES_PER_SECOND = 256 * 1024;
/**
 * Default deadline for one blob transfer of `bytes` (MDK
 * `file_upload_timeout`): 15 minutes, or long enough to move the blob at
 * 256 KiB/s, whichever is longer. Downloads, whose size is unknown in
 * advance, use the 15 minute floor.
 */
export function mediaTransferTimeoutMs(bytes = 0) {
    return Math.max(MEDIA_TRANSFER_TIMEOUT_FLOOR_MS, Math.ceil(bytes / MEDIA_TRANSFER_MIN_BYTES_PER_SECOND) * 1000);
}
function limits(options, closedSignal) {
    const maxBytes = options.maxBytes ?? MAX_MEDIA_BLOB_BYTES;
    const { timeoutMs } = options;
    if (!Number.isSafeInteger(maxBytes) ||
        maxBytes <= MEDIA_TAG_BYTES ||
        (timeoutMs !== undefined &&
            (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0)))
        throw new Error("Invalid media transfer limits");
    const signal = AbortSignal.any([
        closedSignal,
        ...(options.signal ? [options.signal] : []),
    ]);
    return {
        maxBytes,
        signal,
        /**
         * Runs one transfer under the operation's signal plus its own deadline:
         * the caller's `timeoutMs`, else `fallbackMs`, else one sized by `bytes`.
         * The deadline timer is cleared when the transfer settles.
         */
        async transfer(bytes, task, fallbackMs) {
            const deadline = new AbortController();
            const timer = setTimeout(() => deadline.abort(new DOMException("Media transfer timed out", "TimeoutError")), timeoutMs ?? fallbackMs ?? mediaTransferTimeoutMs(bytes));
            const transferSignal = AbortSignal.any([signal, deadline.signal]);
            try {
                return await cancellable(transferSignal, () => task(transferSignal));
            }
            finally {
                clearTimeout(timer);
            }
        },
    };
}
async function cancellable(signal, task) {
    signal.throwIfAborted();
    let abort;
    const cancelled = new Promise((_, reject) => {
        abort = () => reject(signal.reason);
        signal.addEventListener("abort", abort, { once: true });
    });
    try {
        return await Promise.race([task(), cancelled]);
    }
    finally {
        signal.removeEventListener("abort", abort);
    }
}
/**
 * The group's media policy. Uploads need an open group; downloads only need
 * the group's local state (`outbound: false`), so a removed or disbanded
 * group keeps downloading its stored attachments with the policy of its last
 * state, for as long as their messages are stored.
 */
function policyFor(group, outbound = true) {
    if (outbound)
        group.session.assertOutboundOpen();
    else
        group.session.assertOpen();
    const policy = getEncryptedMediaPolicy(group.state.groupContext.extensions);
    if (!policy)
        throw new Error("Encrypted media v2 is not enabled for this group");
    return policy;
}
/**
 * Encrypt every file, upload each blob to every `blossom-v1` endpoint of the
 * group's media policy, and build one guarded kind-9 send intent. The
 * attachment lists every endpoint that accepted the blob; preparation fails
 * only when no endpoint did. No MLS mutation.
 */
export async function prepareMediaMessage(group, files, options) {
    const policy = policyFor(group);
    if (!files.length)
        throw new Error("At least one media attachment is required");
    if (options.tags?.some((tag) => tag[0] === "imeta"))
        throw new Error("Pass attachments as files, not additional imeta tags");
    const expectedParent = group.session.parentToken;
    const { signal, maxBytes, transfer } = limits(options, group.closedSignal);
    let total = 0;
    for (const { blob } of files) {
        if (blob.size === 0)
            throw new Error("Media file must not be empty");
        total += blob.size;
    }
    if (total > maxBytes - MEDIA_TAG_BYTES)
        throw new Error(`Media upload exceeds ${maxBytes - MEDIA_TAG_BYTES} plaintext bytes`);
    const endpoints = policy.defaultBlobEndpoints.filter((endpoint) => endpoint.locatorKind === BLOSSOM_LOCATOR_KIND_V2 &&
        policy.allowedLocatorKinds.includes(endpoint.locatorKind));
    if (!endpoints.length)
        throw new Error("No usable media upload endpoint");
    const assertCurrent = () => {
        group.session.assertOutboundOpen();
        if (group.session.parentToken !== expectedParent)
            throw new StaleMediaPreparationError();
    };
    const attachments = [];
    for (const { blob, metadata } of files) {
        signal.throwIfAborted();
        const prepared = await group.encryptMedia(blob, metadata);
        if (prepared.expectedParent !== expectedParent)
            throw new StaleMediaPreparationError();
        const locators = [];
        let lastError;
        // Once one endpoint has the blob, a mirror gets twice that upload's
        // duration (at least a minute), so a dead mirror cannot hold the send for
        // the full deadline.
        let mirrorMs;
        // Sequential uploads bound memory to one in-flight copy of the blob.
        for (const endpoint of endpoints) {
            assertCurrent();
            try {
                const started = Date.now();
                const value = await transfer(prepared.encrypted.byteLength, (transferSignal) => options.transport.upload({
                    baseUrl: endpoint.baseUrl,
                    data: prepared.encrypted,
                    ciphertextSha256: prepared.attachment.ciphertextSha256,
                    signal: transferSignal,
                    maxBytes,
                }), mirrorMs);
                mirrorMs ??= Math.max(60_000, 2 * (Date.now() - started));
                const locator = { kind: BLOSSOM_LOCATOR_KIND_V2, value };
                // Validate the locator on its own before keeping it.
                encodeMediaImetaTag({ ...prepared.attachment, locators: [locator] });
                if (!locators.some((l) => l.value === value))
                    locators.push(locator);
            }
            catch (error) {
                lastError = error;
                signal.throwIfAborted();
            }
        }
        if (!locators.length)
            throw lastError ?? new Error("No usable media upload endpoint");
        const attachment = { ...prepared.attachment, locators };
        encodeMediaImetaTag(attachment);
        attachments.push(attachment);
    }
    signal.throwIfAborted();
    assertCurrent();
    const pubkey = await group.signer.getPublicKey();
    const rumor = createChatRumor({
        pubkey,
        content: options.caption ?? "",
        tags: [...(options.tags ?? []), ...attachments.map(encodeMediaImetaTag)],
    });
    return {
        rumor,
        attachments,
        intent: {
            ...createApplicationMessageIntent(rumor),
            expectedParent,
            ...(options.signal ? { signal: options.signal } : {}),
        },
    };
}
/** Fetch and decrypt exactly one reference; try fallbacks after corrupt blobs too. */
export async function downloadMediaAttachment(group, attachment, sourceParent, options) {
    return fetchMediaAttachment(group, attachment, (data) => group.decryptMedia(data, attachment, sourceParent), options);
}
/**
 * Fetches one reference from its locators, then the group's current
 * endpoints, and decrypts it with `decrypt`; a blob that fails to decrypt
 * moves on to the next URL. Works for removed and disbanded groups too, with
 * the policy of their last state; only a destroyed or unloaded group fails.
 *
 * @internal
 */
export async function fetchMediaAttachment(group, attachment, decrypt, options) {
    if (!parseMediaImetaTag(encodeMediaImetaTag(attachment)))
        throw new Error("Invalid media attachment");
    // Removed and disbanded groups keep downloading; unload or destroy stops it.
    const { signal, maxBytes, transfer } = limits(options, group.disposedSignal);
    const tried = new Set();
    let lastError;
    for (;;) {
        signal.throwIfAborted();
        // Every contact decision uses current policy, including after a failed
        // fetch yields to an inbound policy replacement/removal.
        const policy = policyFor(group, false);
        const url = resolveMediaFetchUrls(attachment, policy).find((candidate) => !tried.has(candidate));
        if (!url)
            throw lastError ?? new Error("No fetchable media locator");
        tried.add(url);
        try {
            // Sized by the largest blob accepted, so a slow but progressing
            // download of a large file is not cut off at the 15 minute floor.
            const data = await transfer(maxBytes, (transferSignal) => options.transport.fetch({ url, signal: transferSignal, maxBytes }));
            if (data.byteLength > maxBytes)
                throw new Error("Media download exceeds byte limit");
            const stored = await decrypt(data);
            signal.throwIfAborted();
            group.session.assertOpen();
            return stored;
        }
        catch (error) {
            lastError = error;
            signal.throwIfAborted();
        }
    }
}
/** Attachment failures are local; callers retain the original caption and tags. */
export async function downloadMessageMedia(group, tags, sourceParent, options) {
    return Promise.all(getMediaAttachments(tags).map(async (attachment) => {
        try {
            return {
                status: "ready",
                ...(await downloadMediaAttachment(group, attachment, sourceParent, options)),
            };
        }
        catch (error) {
            return { status: "unavailable", attachment, error };
        }
    }));
}
