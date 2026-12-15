import type { NostrEvent } from "applesauce-core/helpers/event";
import { type Proposal } from "../vendor/ts-mls/index.js";
/**
 * Returns the current KeyPackage of every publication slot (one per device),
 * newest first.
 *
 * A slot is the `(author, kind 30443, d)` address. Relays can still serve a
 * slot's older publications, such as a consumed KeyPackage next to its
 * replacement, but only the newest one counts: it is kept by `created_at`, with
 * the lower event id winning a tie (transports/nostr.md). Pass the kind 30443
 * and kind 5 events fetched from the author's write relays; slot deletions are
 * applied first ({@link filterDeletedKeyPackages}) and other kinds are dropped.
 * Inviters must add at most one KeyPackage per device
 * (foundation/key-packages.md, "Selection and lifecycle"), so this is the
 * candidate list to offer.
 */
export declare function selectCurrentKeyPackages<T extends NostrEvent>(events: readonly T[]): T[];
/**
 * Throws when two KeyPackage events name the same device slot: the same author
 * and `d` tag. Only one of them can join, so a commit adding both leaves a
 * member that never arrives (foundation/key-packages.md, "Selection and
 * lifecycle").
 */
export declare function assertOneKeyPackagePerSlot(events: readonly (NostrEvent | undefined)[]): void;
/**
 * Throws when two Add proposals carry KeyPackages with the same leaf signature
 * key, which MLS treats as the same client (RFC 9420 section 12.2). Without
 * this check the commit fails inside MLS with a less helpful message.
 */
export declare function assertOneAddPerClient(proposals: readonly Proposal[]): void;
