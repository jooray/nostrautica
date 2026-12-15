import { expirationIsDue } from "./message-expiration.js";
/**
 * A bounded ledger of application payloads already delivered as `accepted`,
 * keyed by the branch state they decrypted on.
 *
 * Marmot v2 delivers app payloads eagerly — there is no settle-then-release
 * gate yet (that is B5) — so when a convergence fork rewind abandons a branch,
 * the payloads delivered on it MUST be retracted with an `invalidated`
 * notification. This ledger lets the engine find exactly those payloads on a
 * rewind.
 *
 * It holds no protocol state of its own; entries are pruned only below the
 * oldest state still named by retained history or the fork tree. A finite,
 * pruned tree can bound this ledger. With an unpruned full-history tree — and
 * especially `maxRewindCommits: Infinity` — correctness requires unbounded
 * retention until tree pruning exists. Mirrors the bookkeeping darkmatter does in
 * `distributed_convergence.rs` (`AppMessageInvalidated`).
 */
export class DeliveredPayloadLedger {
    #closed = false;
    #invalidated = new Set();
    #witnesses = new Map();
    #entries = new Map();
    /** Number of remembered payloads. */
    get size() {
        let size = 0;
        for (const branch of this.#entries.values())
            size += branch.size;
        return size;
    }
    /** Whether this exact MLS message is recorded against `stateTag`. */
    has(stateTag, message) {
        return this.#entries.get(stateTag)?.has(message) ?? false;
    }
    /** Retained transport envelopes used as witnesses by later fork passes. */
    envelopes() {
        const envelopes = [];
        for (const entry of this.witnesses())
            envelopes.push(entry.envelope);
        for (const branch of this.#entries.values())
            for (const entry of branch.values())
                envelopes.push(entry.envelope);
        return envelopes;
    }
    /** Snapshot bounded by the same tree-aware pruning horizon as live entries. */
    exportEntries() {
        return [...this.#entries.values()].flatMap((branch) => [
            ...branch.values(),
        ]);
    }
    /** Complete rewind outbox, retained until the owner durably records it. */
    exportInvalidated() {
        return [...this.#invalidated];
    }
    acknowledgeInvalidated(entries) {
        for (const entry of entries)
            this.#invalidated.delete(entry);
    }
    /** Restore caller-validated evidence; codecs stay at the transport boundary. */
    importEntries(entries) {
        for (const entry of entries) {
            if (entry.transportId &&
                this.exportEntries().some((existing) => existing.transportId === entry.transportId &&
                    existing.stateTag === entry.stateTag))
                continue;
            this.record(entry);
        }
    }
    /** Remembers a delivered application payload. */
    record(entry) {
        if (this.#closed)
            return;
        if (expirationIsDue(entry.expiration)) {
            this.rememberWitness(entry);
            return;
        }
        let branch = this.#entries.get(entry.stateTag);
        if (!branch) {
            branch = new Map();
            this.#entries.set(entry.stateTag, branch);
        }
        if (!branch.has(entry.message))
            branch.set(entry.message, entry);
    }
    /** Release plaintext whose authenticated source deadline has passed. */
    expire(now) {
        const due = (entry) => entry.expiration !== undefined && entry.expiration <= now;
        for (const [tag, branch] of this.#entries) {
            for (const [message, entry] of branch)
                if (due(entry)) {
                    this.rememberWitness(entry);
                    branch.delete(message);
                }
            if (!branch.size)
                this.#entries.delete(tag);
        }
        for (const entry of this.#invalidated)
            if (due(entry))
                delete entry.payload;
    }
    rememberWitness({ stateTag, epoch, envelope, transportId, rumorId, expiration, }) {
        if (this.#closed)
            return;
        let branch = this.#witnesses.get(stateTag);
        if (!branch) {
            branch = new Map();
            this.#witnesses.set(stateTag, branch);
        }
        branch.set(transportId ?? envelope, {
            stateTag,
            epoch,
            envelope,
            transportId,
            rumorId,
            expiration,
        });
    }
    witnesses() {
        return [...this.#witnesses.values()].flatMap((branch) => [
            ...branch.values(),
        ]);
    }
    /** Permanently discard plaintext on destruction, including late deliveries. */
    destroy() {
        this.#closed = true;
        this.#entries.clear();
        this.#witnesses.clear();
        this.#invalidated.clear();
    }
    /**
     * Removes and returns the payloads abandoned by a rewind to a canonical
     * branch: those delivered strictly after `forkEpoch` whose delivery state is
     * not on the canonical chain (`canonicalTags`). Payloads that decrypted on
     * the canonical branch, and any at or below the fork epoch (shared history),
     * are retained.
     */
    invalidatedByRewind(forkEpoch, canonicalTags) {
        this.expire(BigInt(Math.floor(Date.now() / 1000)));
        const invalidated = [];
        for (const { stateTag, epoch } of this.witnesses())
            if (epoch > forkEpoch && !canonicalTags.has(stateTag))
                this.#witnesses.delete(stateTag);
        for (const [stateTag, branch] of this.#entries) {
            for (const [message, entry] of branch) {
                if (entry.epoch > forkEpoch && !canonicalTags.has(entry.stateTag)) {
                    invalidated.push(entry);
                    this.#invalidated.add({ ...entry });
                    branch.delete(message);
                }
            }
            if (branch.size === 0)
                this.#entries.delete(stateTag);
        }
        return invalidated;
    }
    /**
     * Drops entries below the caller's tree-aware correctness horizon. The
     * engine supplies `min(retained anchor, oldest tree-node epoch)` so no
     * payload still nameable by a fork candidate loses its retraction record.
     */
    pruneBelow(epoch) {
        for (const entry of this.witnesses())
            if (entry.epoch < epoch)
                this.#witnesses.delete(entry.stateTag);
        for (const [stateTag, branch] of this.#entries) {
            for (const [message, entry] of branch)
                if (entry.epoch < epoch)
                    branch.delete(message);
            if (branch.size === 0)
                this.#entries.delete(stateTag);
        }
    }
    /** Only the published tree membership may release completed delivery evidence. */
    commitRetention(tags) {
        const keep = new Set(tags);
        for (const tag of this.#witnesses.keys())
            if (!keep.has(tag))
                this.#witnesses.delete(tag);
        for (const tag of this.#entries.keys())
            if (!keep.has(tag))
                this.#entries.delete(tag);
    }
}
