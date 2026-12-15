import { EventTemplate, NostrEvent, type VerifiedEvent } from "applesauce-core/helpers/event";
export type DeleteKeyPackageEventInput = string | NostrEvent;
export type CreateDeleteKeyPackageEventOptions = {
    /** List of event ids (or full events) to delete */
    events: DeleteKeyPackageEventInput[];
};
/**
 * Creates a NIP-09 delete event (kind 5) to delete one or more KeyPackage
 * events (kind 30443).
 *
 * Both an `e` tag (event id) and an `a` tag (addressable coordinate) are
 * included so relays can match either way. String-only inputs produce only an
 * `e` tag since no pubkey/d is available.
 */
export declare function createDeleteKeyPackageEvent(options: CreateDeleteKeyPackageEventOptions): EventTemplate;
/**
 * Returns KeyPackage publications not covered by a verified NIP-09 slot deletion.
 * Pass the verified kind 30443 and kind 5 events retrieved from the account's
 * write-capable relays. A deletion applies only to its author's exact slot,
 * through its timestamp inclusive (transports/nostr.md, "Slot deletion").
 */
export declare function filterDeletedKeyPackages<T extends NostrEvent = VerifiedEvent>(events: readonly T[]): T[];
