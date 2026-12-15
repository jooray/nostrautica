export function arraysEqual(a, b) {
    if (a.length !== b.length)
        return false;
    return a.every((val, index) => val === b[index]);
}
export function chunk(items, batchSize) {
    const batches = [];
    for (let i = 0; i < items.length; i += batchSize) {
        batches.push(items.slice(i, i + batchSize));
    }
    return batches;
}
