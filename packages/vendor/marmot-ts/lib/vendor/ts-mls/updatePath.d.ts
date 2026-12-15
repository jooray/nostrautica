import { Decoder } from "./codec/tlsDecoder.js";
import { Encoder } from "./codec/tlsEncoder.js";
import { CiphersuiteImpl } from "./crypto/ciphersuite.js";
import { Hash } from "./crypto/hash.js";
import { PrivateKey } from "./crypto/hpke.js";
import { GroupContext } from "./groupContext.js";
import { LeafNodeCommit } from "./leafNode.js";
import { RatchetTree } from "./ratchetTree.js";
import { TreeHashCache } from "./treeHash.js";
import { LeafIndex, NodeIndex } from "./treemath.js";
import { HPKECiphertext } from "./hpkeCiphertext.js";
import { LeafNodePatch } from "./leafNodePatch.js";
/** @public */
export interface UpdatePathNode {
    hpkePublicKey: Uint8Array;
    encryptedPathSecret: HPKECiphertext[];
}
export declare const updatePathNodeEncoder: Encoder<UpdatePathNode>;
export declare const updatePathNodeDecoder: Decoder<UpdatePathNode>;
/** @public */
export interface UpdatePath {
    leafNode: LeafNodeCommit;
    nodes: UpdatePathNode[];
}
export declare const updatePathEncoder: Encoder<UpdatePath>;
export declare const updatePathDecoder: Decoder<UpdatePath>;
export interface PathSecret {
    nodeIndex: number;
    secret: Uint8Array;
    sendTo: number[];
}
export declare function createUpdatePath(mutableTree: RatchetTree, senderLeafIndex: LeafIndex, groupContext: GroupContext, signaturePrivateKey: Uint8Array, cs: CiphersuiteImpl, mutableTreeHashCache: TreeHashCache, excludeNodes: NodeIndex[], patch?: LeafNodePatch): Promise<[RatchetTree, UpdatePath, PathSecret[], PrivateKey, Uint8Array]>;
export declare function applyUpdatePath(mutableTree: RatchetTree, senderLeafIndex: LeafIndex, path: UpdatePath, h: Hash, mutableTreeHashCache: TreeHashCache, isExternal?: boolean, excludeNodes?: NodeIndex[]): Promise<void>;
export declare function firstCommonAncestor(tree: RatchetTree, leafIndex: LeafIndex, senderLeafIndex: LeafIndex): NodeIndex;
export declare function firstMatchAncestor(tree: RatchetTree, leafIndex: LeafIndex, senderLeafIndex: LeafIndex, path: UpdatePath): {
    nodeIndex: NodeIndex;
    resolution: NodeIndex[];
    updateNode: UpdatePathNode | undefined;
};
