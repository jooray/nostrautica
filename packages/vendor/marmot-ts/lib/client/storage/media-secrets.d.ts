/**
 * Encrypted-media secret retention, following MDK's per-epoch secret store
 * (`encrypted_media_secrets.rs`) keyed by fork-history state instead of epoch
 * number.
 *
 * A stored message that carries valid encrypted-media-v2 attachments holds
 * one reference per attachment to the exporter secret of the state it was
 * sent in. The secret is kept while any reference remains, so an attachment
 * stays decryptable for as long as its message is stored. When the last
 * reference to a state goes away the secret is overwritten with zeros and
 * deleted, and the group's retirement watermark is raised to its epoch: a
 * secret at or below the watermark is only remembered or served while a
 * message references it.
 *
 * Every function runs inside a group transaction and awaits only the
 * transaction's own methods. Message rows are deleted only through
 * {@link deleteMessageRow}, which releases their references in the same
 * transaction.
 *
 * @module @category Storage
 * @internal
 */
import { type MediaAttachment } from "../../core/media.js";
import type { GroupReader, GroupTransaction, MediaSecretRefRow, MessageRow } from "./database/types.js";
/** Component whose exporter secrets the store keeps. */
export declare const MEDIA_SECRET_COMPONENT_ID: number;
/** The exporter secret of the state a message was sent in. */
export interface MediaSecretSource {
    /** Hex confirmation tag of the state. */
    stateTag: string;
    epoch: number;
    /** 32-byte `MLS-Exporter("marmot", "encrypted-media", 32)` of that state. */
    secret: Uint8Array;
}
/** The valid encrypted-media-v2 attachments of a message, by `imeta` position. */
export declare function mediaReferencesOf(tags: string[][]): {
    attachmentIndex: number;
    ciphertextSha256: string;
}[];
/**
 * Stores a state's secret (MDK insert rule): allowed above the watermark or
 * while the state is referenced; an existing row is kept. Returns whether a
 * secret for the state is stored afterwards.
 */
export declare function rememberMediaSecret(tx: GroupTransaction, source: MediaSecretSource, now?: number): Promise<boolean>;
/**
 * References a stored message's valid attachments to the state it was sent
 * in and remembers that state's secret. A new reference authorizes its exact
 * state even below the watermark. Returns the number of references.
 */
export declare function referenceMessageMedia(tx: GroupTransaction, row: Pick<MessageRow, "id" | "tags">, source: MediaSecretSource): Promise<number>;
/**
 * Deletes a message's references (all of them, or only those of one state)
 * and retires secrets left unreferenced.
 */
export declare function releaseMessageMedia(tx: GroupTransaction, rumorId: string, stateTag?: string): Promise<void>;
/**
 * For each state without references: raise the watermark to its epoch, then
 * overwrite its secret with zeros and delete it.
 */
export declare function retireMediaSecrets(tx: GroupTransaction, states: ReadonlyMap<string, number>): Promise<void>;
/**
 * Retires every secret and reference (group purge): the watermark goes to the
 * maximum, so nothing can be remembered again without a new reference.
 */
export declare function retireAllMediaSecrets(tx: GroupTransaction): Promise<void>;
/** Deletes a message row and releases its media secret references. */
export declare function deleteMessageRow(tx: GroupTransaction, id: string): Promise<void>;
/** Whether a state's secret may be served: referenced, or above the watermark. */
export declare function mayServeMediaSecret(reader: GroupReader, ref: Pick<MediaSecretRefRow, "stateTag" | "epoch">): Promise<boolean>;
/**
 * Candidate file keys for one attachment of a stored message, one per state
 * the message is referenced from (a rumor carried on two forks has two).
 * Empty when no retained secret covers it. Secrets never leave this function.
 */
export declare function mediaFileKeys(reader: GroupReader, rumorId: string, attachmentIndex: number, attachment: MediaAttachment): Promise<Uint8Array[]>;
