import { bytesToHex, hexToBytes } from "@noble/hashes/utils.js";
const safeEpoch = (epoch) => Number.isSafeInteger(epoch) && epoch >= 0;
const outcomeValid = (outcome) => outcome === "accepted" || outcome === "stale" || outcome === "invalidated";
const HEX_ID = /^[a-f0-9]{64}$/;
/**
 * Durable, group-scoped record of verified transport wrappers handled
 * terminally. Records are staged into the same atomic transaction as the state
 * they produced, so a durable record always means the wrapper's effect is
 * durable.
 */
export class TerminalWrapperLedger {
    db;
    constructor(db) {
        this.db = db;
    }
    /** Corrupt evidence is ignored; the verified wrapper remains processable. */
    async get(eventId) {
        const row = await this.db.wrappers.get(eventId);
        return row && safeEpoch(row.epoch) && outcomeValid(row.outcome)
            ? row.outcome
            : undefined;
    }
    #row(eventId, outcome, epoch, created_at) {
        if (!outcomeValid(outcome) || !safeEpoch(epoch))
            throw new Error("Invalid wrapper record");
        return {
            id: eventId,
            epoch,
            outcome,
            ...(created_at !== undefined && { created_at }),
        };
    }
    /** Stages a terminal record into a caller-owned atomic batch. */
    stage(batch, eventId, outcome, epoch, created_at) {
        batch.putWrapper(this.#row(eventId, outcome, epoch, created_at));
    }
    /** Records a terminal outcome that changes no other state (e.g. self-echo). */
    async record(eventId, outcome, epoch, created_at) {
        const row = this.#row(eventId, outcome, epoch, created_at);
        await this.db.transaction((tx) => tx.wrappers.put(row));
    }
    /** Stages deletion of records strictly below the retention floor. */
    stageCompaction(batch, floorEpoch, pinnedIds = new Set()) {
        if (!safeEpoch(floorEpoch))
            throw new Error("Invalid wrapper retention epoch");
        batch.deleteWrappersBelow(floorEpoch, [...pinnedIds]);
    }
    /** Removes every record (terminal group cleanup). */
    async clear() {
        await this.db.transaction((tx) => tx.wrappers.deleteBelow(Number.MAX_SAFE_INTEGER));
    }
}
/** Whether a stored effect row is well-formed (and keyed by its digest). */
function validEffect(row, digest) {
    const effect = row;
    return (!!effect &&
        typeof effect === "object" &&
        typeof effect.digest === "string" &&
        HEX_ID.test(effect.digest) &&
        (digest === undefined || effect.digest === digest) &&
        (effect.state === "pending" || effect.state === "observed") &&
        (effect.direction === "withdrawal" || effect.direction === "adoption") &&
        Array.isArray(effect.notifications) &&
        (effect.forkEpoch === undefined || safeEpoch(effect.forkEpoch)) &&
        (effect.direction !== "withdrawal" || safeEpoch(effect.forkEpoch)) &&
        (effect.producingEpoch === undefined || safeEpoch(effect.producingEpoch)) &&
        effect.notifications.every((notification) => !!notification &&
            typeof notification === "object" &&
            typeof notification.commitDigest === "string" &&
            HEX_ID.test(notification.commitDigest)));
}
function encodeNotifications(notifications) {
    return notifications.map((notification) => ({
        ...notification,
        commitDigest: bytesToHex(notification.commitDigest),
    }));
}
function decodeNotifications(notifications) {
    return notifications.map((notification) => ({
        ...notification,
        commitDigest: hexToBytes(notification.commitDigest),
    }));
}
/**
 * Durable observation verdicts for branch-selection withdrawal/re-adoption,
 * one `effects` row per commit digest. Every change is a read-modify-write
 * inside one group transaction.
 */
export class ConvergenceEffectLedger {
    db;
    constructor(db) {
        this.db = db;
    }
    /** Atomically updates one digest's row. */
    async #update(digest, change) {
        const hex = bytesToHex(digest);
        await this.db.transaction(async (tx) => {
            const row = await tx.effects.get(hex);
            const next = change(validEffect(row, hex) ? row : undefined);
            if (!next)
                return;
            await tx.effects.put(next);
        });
    }
    async #get(digest) {
        const hex = bytesToHex(digest);
        const row = await this.db.effects.get(hex);
        return validEffect(row, hex) ? row : undefined;
    }
    async prepareWithdrawal(digest, forkEpoch, notifications) {
        const existing = await this.#get(digest);
        if (existing?.direction === "withdrawal")
            return existing.state === "pending";
        const producing = notifications.find((notification) => notification.kind === "epochAdvanced" &&
            bytesToHex(notification.commitDigest) === bytesToHex(digest));
        const row = {
            digest: bytesToHex(digest),
            producingEpoch: producing?.to,
            state: "pending",
            direction: "withdrawal",
            forkEpoch,
            notifications: encodeNotifications(notifications),
        };
        await this.#update(digest, () => row);
        return true;
    }
    async prepareAdoption(digest, notifications) {
        const existing = await this.#get(digest);
        if (!existing)
            return false;
        if (existing.direction === "adoption")
            return existing.state === "pending";
        if (existing.state !== "observed")
            return false;
        const row = {
            digest: existing.digest,
            producingEpoch: existing.producingEpoch,
            state: "pending",
            direction: "adoption",
            notifications: encodeNotifications(notifications),
        };
        await this.#update(digest, () => row);
        return true;
    }
    async acknowledge(digest, direction) {
        await this.#update(digest, (existing) => existing &&
            existing.direction === direction &&
            existing.state === "pending"
            ? { ...existing, state: "observed" }
            : undefined);
    }
    async pending() {
        const pending = [];
        for (const row of await this.db.effects.byState("pending")) {
            if (!validEffect(row) || row.state !== "pending")
                continue;
            const digest = hexToBytes(row.digest);
            const notifications = decodeNotifications(row.notifications);
            pending.push(row.direction === "withdrawal"
                ? {
                    kind: "stateInvalidated",
                    commitDigest: digest,
                    forkEpoch: row.forkEpoch,
                    withdrawn: notifications,
                }
                : {
                    kind: "stateRevalidated",
                    commitDigest: digest,
                    effectId: digest,
                    notifications,
                });
        }
        return pending;
    }
    /** Stages retirement of observed effects no retained member names. */
    stageCompaction(batch, digests) {
        batch.then(async (tx) => {
            for (const row of await tx.effects.byState("observed"))
                if (validEffect(row) &&
                    row.state === "observed" &&
                    !digests.has(row.digest))
                    await tx.effects.delete(row.digest);
        });
    }
    /** A corrupt row blocks provenance release. */
    async hasOpaqueDependency() {
        const rows = [
            ...(await this.db.effects.byState("pending")),
            ...(await this.db.effects.byState("observed")),
        ];
        return rows.some((row) => !validEffect(row));
    }
    /** Removes every effect (terminal group cleanup). */
    static async clear(tx) {
        for (const state of ["pending", "observed"])
            for (const row of await tx.effects.byState(state))
                await tx.effects.delete(row.digest);
    }
}
