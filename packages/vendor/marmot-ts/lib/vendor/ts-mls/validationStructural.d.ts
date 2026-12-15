import { GroupContext } from "./groupContext.js";
import { LeafNodeCommit, LeafNodeKeyPackage, LeafNodeUpdate } from "./leafNode.js";
import { RequiredCapabilities } from "./requiredCapabilities.js";
import { MlsError } from "./mlsError.js";
import { Capabilities } from "./capabilities.js";
import { Signature } from "./crypto/signature.js";
import { LifetimeConfig } from "./lifetimeConfig.js";
import { KeyPackage } from "./keyPackage.js";
/**
 * Verifies a LeafNode according to section 7.3.
 * Crucially it does not include 7.3.y and 7.3.z
 *
 * This covers the following cases from 7.3:
 *   When a LeafNode is received by a group member in an [..] Update, or Commit message
 *   When a client validates a ratchet tree, e.g., when joining a group or after processing a Commit
 *
 * This doesn't need to be called when a commit is being created!
 */
export declare function validateLeafNodeUpdateOrCommit(leafNode: LeafNodeCommit | LeafNodeUpdate, leafIndex: number, requiredCapabilities: RequiredCapabilities | undefined, groupContext: GroupContext, s: Signature): Promise<MlsError | undefined>;
/**
 * Verifies a LeafNode according to section 7.3.
 * Crucially it does not include 7.3.y and 7.3.z
 *
 * This covers the following cases from 7.3:
 *   When a LeafNode is downloaded in a KeyPackage, before it is used to add the client to the group
 *   When a LeafNode is received by a group member in an Add [..] message
 *   When a client validates a ratchet tree, e.g., when joining a group or after processing a Commit
 *
 * This doesn't need to be called when a commit is being created!
 */
export declare function validateLeafNodeKeyPackage(leafNode: LeafNodeKeyPackage, requiredCapabilities: RequiredCapabilities | undefined, sentByClient: boolean, config: LifetimeConfig, s: Signature): Promise<MlsError | undefined>;
/**
 * Validates a KeyPackage according to section 10.1.:
 * The validity of a KeyPackage needs to be verified at a few stages:
 *   When a KeyPackage is downloaded by a group member, before it is used to add the client to the group
 *   When a KeyPackage is received by a group member in an Add message
 * Includes 7.3. Leaf Node Validation.
 *
 * Crucially, it doesn't contain 7.3.y and 7.3.z
 *
 * This does not need to be called when creating a commit!
 * Instead when creating a commit call validateLeafNodeLifeTime
 */
export declare function validateKeyPackage(kp: KeyPackage, groupContext: GroupContext, requiredCapabilities: RequiredCapabilities | undefined, sentByClient: boolean, config: LifetimeConfig, s: Signature): Promise<MlsError | undefined>;
export declare function capabiltiesAreSupported(caps: RequiredCapabilities, cs: Capabilities): boolean;
export declare function supportsNonDefaultProposalType(proposalType: number, supportedTypes: readonly number[]): boolean;
