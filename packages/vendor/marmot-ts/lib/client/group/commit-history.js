/** @module @category Client - Group */
import { bytesToHex } from "@noble/hashes/utils.js";
import { defaultProposalTypes, getCredentialFromLeafIndex, selfRemoveProposalType, } from "../../vendor/ts-mls/index.js";
import { appComponentName } from "../../core/client-state.js";
import { getCredentialPubkey } from "../../core/credential.js";
import { deriveStateNotifications } from "../../engine/state-notifications.js";
import { framedCommitProposalsWithSender } from "../../engine/wire-format.js";
/** Retained material that cannot be read is treated as pruned. */
function missing(read) {
    return read.catch(() => undefined);
}
function leafPubkey(state, leafIndex) {
    if (!state || leafIndex === undefined)
        return undefined;
    try {
        return getCredentialPubkey(getCredentialFromLeafIndex(state.ratchetTree, leafIndex));
    }
    catch {
        return undefined;
    }
}
function describeChanges(parent, child, committer, proposals) {
    const notifications = deriveStateNotifications({
        parentState: parent,
        resultingState: child,
        commitDigest: new Uint8Array(),
    });
    const leavers = new Set();
    const keyUpdates = new Set();
    if (proposals?.length === 0 && committer)
        keyUpdates.add(committer);
    for (const { proposal, senderLeafIndex } of proposals ?? []) {
        const sender = leafPubkey(parent, senderLeafIndex);
        if (!sender)
            continue;
        if (proposal.proposalType === selfRemoveProposalType)
            leavers.add(sender);
        else if (proposal.proposalType === defaultProposalTypes.update)
            keyUpdates.add(sender);
    }
    const changes = [];
    for (const notification of notifications)
        if (notification.kind === "memberAdded")
            changes.push({ type: "memberAdded", pubkey: notification.pubkey });
        else if (notification.kind === "memberRemoved")
            changes.push({
                type: leavers.has(notification.pubkey) ? "memberLeft" : "memberRemoved",
                pubkey: notification.pubkey,
            });
    for (const pubkey of [...keyUpdates].sort())
        changes.push({ type: "keyUpdate", pubkey });
    for (const notification of notifications)
        if (notification.kind === "componentChanged")
            changes.push({
                type: "componentChanged",
                componentId: notification.componentId,
                component: appComponentName(notification.componentId) ??
                    `0x${notification.componentId.toString(16).padStart(4, "0")}`,
            });
    return changes;
}
/**
 * Describes each epoch on the canonical path (root → `canonicalTipTag`) of a
 * group's history tree, oldest first. Works from retained data only: an entry
 * whose parent state was pruned keeps its epoch and commit identity but omits
 * `changes`, and fields that cannot be resolved are omitted rather than
 * guessed. Never throws for missing history.
 */
export async function buildCommitHistory(tree, canonicalTipTag) {
    const entries = [];
    // Each state is the parent of the next node on the path; decode it once.
    let parent;
    for (const tag of tree.path(canonicalTipTag) ?? []) {
        const node = tree.node(tag);
        if (!node)
            break;
        const child = await missing(tree.stateAt(tag));
        const entry = { epoch: node.epoch, tag };
        entries.push(entry);
        if (node.edge)
            await describeCommit(tree, entry, node.edge, parent, child);
        parent = child;
    }
    return entries;
}
async function describeCommit(tree, entry, edge, parent, child) {
    entry.commitDigest = bytesToHex(edge.commitDigest);
    const message = await missing(tree.commitMessageOf(entry.tag));
    const framed = parent && message
        ? framedCommitProposalsWithSender(message, parent)
        : undefined;
    const senderLeaf = framed?.senderLeafIndex ?? edge.senderLeafIndex;
    // A committer never removes its own leaf, so the resulting state resolves
    // it too when the parent state was pruned.
    const committer = leafPubkey(parent, senderLeaf) ??
        leafPubkey(child, senderLeaf) ??
        (await missing(tree.ownCommitStampOf(entry.tag)))?.committer;
    if (committer)
        entry.committer = committer;
    if (parent && child)
        entry.changes = describeChanges(parent, child, committer, framed?.proposals);
}
