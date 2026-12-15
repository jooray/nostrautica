import type { GroupHistoryTree } from "../../engine/history-tree.js";
/** One readable effect of a commit on the group. */
export type CommitChange = 
/** The account gained its first leaf in the group. */
{
    type: "memberAdded";
    pubkey: string;
}
/** The account lost its last leaf to another member's Remove. */
 | {
    type: "memberRemoved";
    pubkey: string;
}
/** The account lost its last leaf through its own SelfRemove (a leave). */
 | {
    type: "memberLeft";
    pubkey: string;
}
/**
 * The member rotated its own leaf keys: an Update proposal it sent, or the
 * committer of an empty (self-update) commit.
 */
 | {
    type: "keyUpdate";
    pubkey: string;
}
/** A GroupContext app component (group metadata) changed. */
 | {
    type: "componentChanged";
    componentId: number;
    /** The component's registered name, or its hex id when unknown. */
    component: string;
};
/** The commit that produced one epoch on the group's canonical history. */
export interface CommitHistoryEntry {
    /** The epoch the commit produced. */
    epoch: number;
    /** Hex confirmation tag of the resulting state (the fork-tree node id). */
    tag: string;
    /**
     * Hex SHA-256 of the commit message. Absent for the epoch the local history
     * starts at when no commit produced it here (group creation or a join).
     */
    commitDigest?: string;
    /** The committer's Nostr pubkey (hex), when it can be resolved. */
    committer?: string;
    /**
     * What the commit changed, in a fixed order: additions, removals and
     * leaves, key updates, then component changes. Absent when the state before
     * the commit is not retained (the oldest retained epoch), so the change
     * cannot be derived.
     */
    changes?: CommitChange[];
}
/**
 * Describes each epoch on the canonical path (root → `canonicalTipTag`) of a
 * group's history tree, oldest first. Works from retained data only: an entry
 * whose parent state was pruned keeps its epoch and commit identity but omits
 * `changes`, and fields that cannot be resolved are omitted rather than
 * guessed. Never throws for missing history.
 */
export declare function buildCommitHistory(tree: GroupHistoryTree, canonicalTipTag: string): Promise<CommitHistoryEntry[]>;
