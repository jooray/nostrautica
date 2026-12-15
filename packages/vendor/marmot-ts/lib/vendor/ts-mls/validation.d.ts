import { AuthenticationService } from "./authenticationService.js";
import { CiphersuiteImpl } from "./crypto/ciphersuite.js";
import { GroupContextExtension } from "./extension.js";
import { GroupContext } from "./groupContext.js";
import { LifetimeConfig } from "./lifetimeConfig.js";
import { MlsError, ValidationError } from "./mlsError.js";
import { Proposal, Reinit } from "./proposal.js";
import { RatchetTree } from "./ratchetTree.js";
import { TreeHashCache } from "./treeHash.js";
export declare function validateExternalSenders(extensions: GroupContextExtension[], authService: AuthenticationService): Promise<MlsError | undefined>;
/**
 * Validates entire ratchetTree, as instructed by section 12.4.3.1:
 * Verify that the tree hash of the ratchet tree matches the tree_hash field in GroupInfo.
 * For each non-empty parent node, verify that it is "parent-hash valid", as described in Section 7.9.2.
 * For each non-empty leaf node, validate the LeafNode as described in Section 7.3.
 * For each non-empty parent node and each entry in the node's unmerged_leaves field:
 *    Verify that the entry represents a non-blank leaf node that is a descendant of the parent node.
 *    Verify that every non-blank intermediate node between the leaf node and the parent node also has an entry for the leaf node in its unmerged_leaves.
 *    Verify that the encryption key in the parent node does not appear in any other node of the tree.
 */
export declare function validateRatchetTree(tree: RatchetTree, groupContext: GroupContext, config: LifetimeConfig, authService: AuthenticationService, treeHash: Uint8Array, cs: CiphersuiteImpl, mutableTreeHashCache?: TreeHashCache): Promise<MlsError | undefined>;
export declare function throwIfDefined(err: MlsError | undefined): void;
export declare function validateReinit(reinit: Reinit, gc: GroupContext): ValidationError | undefined;
export declare function validateAppDataUpdateProposals(allProposals: readonly {
    proposal: Proposal;
}[], gceExtensions: GroupContextExtension[] | undefined, currentExtensions: GroupContextExtension[]): ValidationError | undefined;
