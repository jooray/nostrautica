/**
 * The media cache backend contract: a small async store of decrypted,
 * verified media bodies, namespaced by group.
 *
 * @module @category Client - Media Cache
 */
const HEX = /^[0-9a-f]+$/;
const HASH = /^[0-9a-f]{64}$/;
/** Whether `value` is a lowercase hex group id. */
export function isMediaCacheGroupId(value) {
    return value.length > 0 && value.length % 2 === 0 && HEX.test(value);
}
/** Whether `value` is a lowercase hex SHA-256. */
export function isMediaCacheHash(value) {
    return HASH.test(value);
}
/** Throws unless the key is a lowercase hex group id and SHA-256. */
export function assertMediaCacheKey(groupId, hash) {
    if (!isMediaCacheGroupId(groupId))
        throw new Error("Media cache group id must be lowercase hex");
    if (hash !== undefined && !isMediaCacheHash(hash))
        throw new Error("Media cache hash must be a lowercase hex SHA-256");
}
