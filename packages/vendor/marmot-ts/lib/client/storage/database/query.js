/** Canonical unsigned decimal integers sort by digit count, then lexically. */
export function compareExpiry(a, b) {
    return a.length - b.length || (a < b ? -1 : a > b ? 1 : 0);
}
export function currentUnixSecond() {
    return String(Math.floor(Date.now() / 1000));
}
export function isExpired(row) {
    return (row.expiresAt !== undefined &&
        compareExpiry(row.expiresAt, currentUnixSecond()) <= 0);
}
/** Newest first, then id ascending. */
export function compareMessages(a, b) {
    if (a.createdAt !== b.createdAt)
        return b.createdAt - a.createdAt;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}
/** NIP-01 indexes single-letter tags (`a`–`z`, `A`–`Z`). */
const INDEXABLE_TAG = /^[a-zA-Z]$/;
/** The indexable tag keys of a message: `"<letter>:<value>"`, deduplicated. */
export function indexTags(tags) {
    const keys = new Set();
    for (const tag of tags)
        if (tag.length >= 2 && INDEXABLE_TAG.test(tag[0]))
            keys.add(`${tag[0]}:${tag[1]}`);
    return [...keys];
}
/**
 * Normalizes a NIP-01 filter for message rows, with the semantics of
 * applesauce's `matchFilter`: `&` (NIP-91) values must all be present, `#`
 * values also listed under `&` are dropped from the `#` clause, and a clause
 * left empty is ignored. Only single-letter tags are indexed, so a non-empty
 * clause on any other tag name matches nothing. Unlike `matchFilter`, a
 * `since` or `until` of `0` is a bound, and `search` (NIP-50) is a
 * case-insensitive substring match on the content. Unknown keys are ignored.
 */
export function compileMessageFilter(filter) {
    const plan = { possible: true, allTags: [], anyTags: [] };
    const all = new Map();
    const any = new Map();
    for (const [key, value] of Object.entries(filter)) {
        if (value === undefined)
            continue;
        if (key[0] === "&")
            all.set(key.slice(1), value);
        else if (key[0] === "#")
            any.set(key.slice(1), value);
    }
    for (const [name, values] of all) {
        if (!values.length)
            continue;
        if (!INDEXABLE_TAG.test(name))
            plan.possible = false;
        for (const value of new Set(values))
            plan.allTags.push(`${name}:${value}`);
    }
    for (const [name, values] of any) {
        const required = all.get(name) ?? [];
        const alternatives = [...new Set(values)].filter((value) => !required.includes(value));
        if (!alternatives.length)
            continue;
        if (!INDEXABLE_TAG.test(name))
            plan.possible = false;
        plan.anyTags.push(alternatives.map((value) => `${name}:${value}`));
    }
    if (filter.ids)
        plan.ids = filter.ids;
    if (filter.kinds)
        plan.kinds = filter.kinds;
    if (filter.authors)
        plan.authors = filter.authors;
    if (filter.since !== undefined)
        plan.since = filter.since;
    if (filter.until !== undefined)
        plan.until = filter.until;
    if (filter.limit !== undefined)
        plan.limit = Math.max(0, filter.limit);
    if (filter.search)
        plan.search = filter.search.toLowerCase();
    if (plan.ids?.length === 0 ||
        plan.kinds?.length === 0 ||
        plan.authors?.length === 0 ||
        plan.limit === 0 ||
        (plan.since !== undefined &&
            plan.until !== undefined &&
            plan.since > plan.until))
        plan.possible = false;
    return plan;
}
/** Whether a message satisfies a compiled filter (ignoring `limit`). */
export function matchesMessage(row, plan) {
    if (!plan.possible || isExpired(row))
        return false;
    if (plan.ids && !plan.ids.includes(row.id))
        return false;
    if (plan.kinds && !plan.kinds.includes(row.kind))
        return false;
    if (plan.authors && !plan.authors.includes(row.pubkey))
        return false;
    if (plan.since !== undefined && row.createdAt < plan.since)
        return false;
    if (plan.until !== undefined && row.createdAt > plan.until)
        return false;
    if (plan.allTags.length || plan.anyTags.length) {
        const keys = new Set(indexTags(row.tags));
        if (!plan.allTags.every((key) => keys.has(key)))
            return false;
        for (const alternatives of plan.anyTags)
            if (!alternatives.some((key) => keys.has(key)))
                return false;
    }
    if (plan.search !== undefined &&
        !row.content.toLowerCase().includes(plan.search))
        return false;
    return true;
}
/**
 * Answers a message filter over in-memory rows: matching rows, newest first
 * (then id ascending), truncated to `limit`. A reference implementation for
 * adapters that cannot index.
 */
export function selectMessages(rows, filter) {
    const plan = compileMessageFilter(filter);
    if (!plan.possible)
        return [];
    const found = [];
    for (const row of rows)
        if (matchesMessage(row, plan))
            found.push(row);
    found.sort(compareMessages);
    return plan.limit === undefined ? found : found.slice(0, plan.limit);
}
/** The node fields of a {@link HistoryRow}, without its MLS material. */
export function historyNodeOf(row) {
    const node = { tag: row.tag, epoch: row.epoch };
    if (row.parentTag !== undefined)
        node.parentTag = row.parentTag;
    if (row.commitDigest !== undefined)
        node.commitDigest = row.commitDigest;
    if (row.senderLeafIndex !== undefined)
        node.senderLeafIndex = row.senderLeafIndex;
    return node;
}
/** Applies a {@link GroupRecordUpdate}: `null` deletes, `undefined` keeps. */
export function applyGroupUpdate(record, update) {
    const next = { ...record };
    for (const [key, value] of Object.entries(update)) {
        if (value === undefined)
            continue;
        if (value === null)
            delete next[key];
        else
            next[key] = value;
    }
    return next;
}
