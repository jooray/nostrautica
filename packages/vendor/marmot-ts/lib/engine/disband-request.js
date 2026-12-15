/** @module @category Engine */
/** Validates loaded disband convergence evidence; throws when malformed. */
export function validateDisbandConvergence(value) {
    const record = value;
    if (!record ||
        typeof record !== "object" ||
        !Number.isSafeInteger(record.generation) ||
        !Number.isSafeInteger(record.baseEpoch) ||
        typeof record.openedAtWallMs !== "number" ||
        typeof record.deadlineWallMs !== "number" ||
        typeof record.lastRelevantInputWallMs !== "number" ||
        !Array.isArray(record.candidates))
        throw new Error("Invalid disband convergence record");
    for (const candidate of record.candidates) {
        if (!candidate ||
            typeof candidate.commitDigest !== "string" ||
            typeof candidate.actorPubkey !== "string" ||
            !/^[0-9a-f]{64}$/i.test(candidate.commitDigest) ||
            !/^[0-9a-f]{64}$/i.test(candidate.actorPubkey) ||
            !Number.isSafeInteger(candidate.sourceEpoch) ||
            typeof candidate.parentTag !== "string" ||
            typeof candidate.childTag !== "string" ||
            !(candidate.commitMessage instanceof Uint8Array) ||
            !(candidate.resultingState instanceof Uint8Array))
            throw new Error("Invalid disband convergence record");
    }
    return record;
}
/** Validates a loaded disband request; throws when malformed. */
export function validateDisbandRequest(value) {
    if (!value || typeof value !== "object")
        throw new Error("Invalid disband request record");
    const record = value;
    if (typeof record.requestedAtMs !== "number" ||
        !Number.isFinite(record.requestedAtMs) ||
        (record.lastPreparedEpoch !== null &&
            (typeof record.lastPreparedEpoch !== "number" ||
                !Number.isSafeInteger(record.lastPreparedEpoch) ||
                record.lastPreparedEpoch < 0)))
        throw new Error("Invalid disband request record");
    if (record.status === "pending") {
        return {
            status: "pending",
            requestedAtMs: record.requestedAtMs,
            lastPreparedEpoch: record.lastPreparedEpoch,
        };
    }
    if (record.status === "failed" &&
        (record.reason === "NoLongerMember" || record.reason === "NoLongerAdmin") &&
        record.lastPreparedEpoch === null) {
        return {
            status: "failed",
            reason: record.reason,
            requestedAtMs: record.requestedAtMs,
            lastPreparedEpoch: null,
        };
    }
    throw new Error("Invalid disband request record");
}
