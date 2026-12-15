/** @module @category Client - Session */
import type { NostrEvent } from "applesauce-core/helpers/event";
import type { DeliveredAppPayload } from "../../engine/delivered-payloads.js";
import type { GroupHistoryTree } from "../../engine/history-tree.js";
import type { DeliveryRow } from "./database/types.js";
/** The `deliveries` row id of a delivered payload, or `undefined` if unattributable. */
export declare function deliveryId(entry: Pick<DeliveredAppPayload<NostrEvent>, "stateTag" | "transportId" | "rumorId">): string | undefined;
/** Fields of a `deliveries` row that do not come from the payload itself. */
export interface DeliveryRowFields {
    /** When the delivery was recorded (unix seconds). */
    createdAt: number;
    /** Whether the row carries re-adoption evidence. */
    evidence: boolean;
}
/**
 * The `deliveries` row of an attributable delivery (see {@link deliveryId}).
 * Evidence holds no epoch secrets: only an already-delivered payload and its
 * provenance.
 */
export declare function toDeliveryRow(entry: DeliveredAppPayload<NostrEvent>, fields: DeliveryRowFields): DeliveryRow;
/** A redacted witness still has to name a real retained branch and signed envelope. */
export declare function deliveryWitness(row: DeliveryRow, tree: GroupHistoryTree): NostrEvent;
/**
 * Decodes a row's re-adoption evidence. Rejects corrupt records rather than
 * invent identity or branch attribution.
 */
export declare function fromDeliveryRow(row: DeliveryRow, tree: GroupHistoryTree): DeliveredAppPayload<NostrEvent>;
