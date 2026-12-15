import { getEventHash } from "applesauce-core/helpers/event";
import { bytesToHex } from "@noble/hashes/utils.js";
import { decode, encode, mlsMessageDecoder, mlsMessageEncoder } from "../../vendor/ts-mls/index.js";
import { deserializeApplicationData } from "../../core/application-rumor.js";
import { framedEpoch } from "../../engine/wire-format.js";
import { defaultVerifyEvent, safeVerifyEvent } from "../verify.js";
/** The `deliveries` row id of a delivered payload, or `undefined` if unattributable. */
export function deliveryId(entry) {
    if (!entry.rumorId || !entry.transportId)
        return undefined;
    return `${entry.stateTag}:${entry.transportId}`;
}
/**
 * The `deliveries` row of an attributable delivery (see {@link deliveryId}).
 * Evidence holds no epoch secrets: only an already-delivered payload and its
 * provenance.
 */
export function toDeliveryRow(entry, fields) {
    const id = deliveryId(entry);
    if (!id)
        throw new Error("Unattributable delivery");
    return {
        id,
        rumorId: entry.rumorId,
        stateTag: entry.stateTag,
        epoch: entry.epoch,
        transportId: entry.transportId,
        createdAt: fields.createdAt,
        expiresAt: entry.expiration?.toString(),
        evidence: fields.evidence
            ? {
                envelope: entry.envelope,
                message: encode(mlsMessageEncoder, entry.message),
                payload: entry.payload,
                commitDigest: entry.commitDigest && bytesToHex(entry.commitDigest),
            }
            : undefined,
    };
}
function sameBytes(a, b) {
    return a.length === b.length && a.every((byte, index) => byte === b[index]);
}
/** A redacted witness still has to name a real retained branch and signed envelope. */
export function deliveryWitness(row, tree) {
    const event = row.witness;
    if (!event ||
        event.kind !== 445 ||
        event.id !== row.transportId ||
        tree.node(row.stateTag)?.epoch !== row.epoch ||
        row.id !== `${row.stateTag}:${event.id}` ||
        getEventHash(event) !== event.id ||
        !safeVerifyEvent(defaultVerifyEvent, event))
        throw new Error("Invalid redacted delivery witness");
    return event;
}
/**
 * Decodes a row's re-adoption evidence. Rejects corrupt records rather than
 * invent identity or branch attribution.
 */
export function fromDeliveryRow(row, tree) {
    const evidence = row.evidence;
    if (!evidence ||
        typeof evidence !== "object" ||
        !(evidence.payload instanceof Uint8Array) ||
        !(evidence.message instanceof Uint8Array) ||
        (evidence.commitDigest !== undefined &&
            (typeof evidence.commitDigest !== "string" ||
                !/^(?:[a-f0-9]{2})*$/.test(evidence.commitDigest))))
        throw new Error("Invalid delivered evidence version/shape");
    const node = typeof row.stateTag === "string" ? tree.node(row.stateTag) : undefined;
    if (!node ||
        !Number.isSafeInteger(row.epoch) ||
        row.epoch < 0 ||
        row.epoch !== node.epoch)
        throw new Error("Invalid delivered evidence branch");
    const payload = evidence.payload;
    const rumorId = deserializeApplicationData(payload).id.toLowerCase();
    const envelope = evidence.envelope;
    if (row.rumorId !== rumorId ||
        !envelope ||
        row.transportId !== envelope.id ||
        typeof row.transportId !== "string" ||
        !/^[a-f0-9]{64}$/.test(row.transportId) ||
        getEventHash(envelope) !== row.transportId ||
        envelope.kind !== 445 ||
        !safeVerifyEvent(defaultVerifyEvent, envelope))
        throw new Error("Invalid delivered evidence identity");
    const digest = node.edge?.commitDigest;
    if (evidence.commitDigest !== (digest && bytesToHex(digest)))
        throw new Error("Invalid delivered evidence producing edge");
    const message = decode(mlsMessageDecoder, evidence.message);
    const sourceEpoch = message && framedEpoch(message);
    // A historical-receiver-only delivery can be attributed to a later tip
    // when no full source snapshot remains. It is valid retraction evidence,
    // but mediaSourceForRumor refuses to treat it as exact source provenance.
    if (!message ||
        sourceEpoch === undefined ||
        sourceEpoch < 0n ||
        sourceEpoch > BigInt(row.epoch) ||
        !sameBytes(encode(mlsMessageEncoder, message), evidence.message))
        throw new Error("Invalid delivered evidence MLS message");
    return {
        epoch: row.epoch,
        expiration: row.expiresAt === undefined ? undefined : BigInt(row.expiresAt),
        stateTag: row.stateTag,
        envelope,
        transportId: row.transportId,
        rumorId,
        payload,
        message,
        commitDigest: digest,
    };
}
