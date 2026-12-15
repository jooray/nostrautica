import { KeyPackageEqualityConfig } from "./keyPackageEqualityConfig.js";
import { RatchetTree } from "./ratchetTree.js";
import { RequiredCapabilities } from "./requiredCapabilities.js";
import { LeafIndex } from "./treemath.js";
import { KeyPackage } from "./keyPackage.js";
import { AuthenticationService, CredentialBatchItem } from "./authenticationService.js";
import { ExternalSender } from "./externalSender.js";
import { UpdatePathNode } from "./updatePath.js";
import { ValidationError } from "./mlsError.js";
import { LeafChange } from "./leafChange.js";
import { ClientConfig } from "./clientConfig.js";
import { Signature } from "./crypto/signature.js";
import { GroupContext } from "./groupContext.js";
import { GroupContextExtension } from "./extension.js";
export type AuthIndices = {
    authInput: CredentialBatchItem[][];
    treeIndexes: TreeValidationIndexes;
};
export interface TreeValidationIndexes {
    proposedCredentialTypes: ReadonlySet<number>;
    hpkeKeys: ReadonlySet<string>;
    signatureKeys: ReadonlyMap<string, LeafIndex | null>;
}
export interface ParsedGroupContextExtensions {
    groupContextExtensions: GroupContextExtension[];
    authenticated: boolean;
    newExternalSenders: ExternalSender[] | undefined;
    newRequiredCapabilities: RequiredCapabilities | undefined;
}
export interface LeafValidationInput {
    adds: readonly {
        keyPackage: KeyPackage;
        authenticated: boolean;
        sentByClient: boolean;
    }[];
    leafChanges: Map<LeafIndex, LeafChange>;
    removals: Set<LeafIndex>;
    nonDefaultProposalTypes?: ReadonlySet<number>;
    groupContextExtensions: ParsedGroupContextExtensions | undefined;
}
/**
 * This function validates new leafNodes and checks them for structural integrity, and that they support any requiredCapabilities.
 *  Gets all hpke keys, signature keys, keypackages and credential types from the input for later validation
 */
export declare function validateProposalsExtractAuthIndices(leafValidationInput: LeafValidationInput, updatePathNodes: UpdatePathNode[] | undefined, requiredCaps: RequiredCapabilities | undefined, groupContext: GroupContext, effectiveGroupContextExtensions: GroupContextExtension[], config: ClientConfig, batchSize: number, s: Signature): Promise<AuthIndices>;
/**
 * This function validates new leafNodes and checks that they support any requiredCapabilities.
 * Validates key uniqueness, capabilites, etc.
 */
export declare function validateProposalsAgainstFullTree(tree: RatchetTree, input: TreeValidationIndexes, proposals: LeafValidationInput, config: KeyPackageEqualityConfig, removals: Set<LeafIndex>, newGroupContextExtensions: {
    groupContextExtensions: GroupContextExtension[];
    newRequiredCapabilities: RequiredCapabilities | undefined;
} | undefined): ValidationError | undefined;
export declare function authenticateCredentials(authInput: CredentialBatchItem[][], authService: AuthenticationService): Promise<import("./authenticationService.js").AuthenticationResult>;
