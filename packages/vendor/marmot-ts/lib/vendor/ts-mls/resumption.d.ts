import { ClientState } from "./clientState.js";
import { CreateCommitResult } from "./createCommit.js";
import { CiphersuiteName } from "./crypto/ciphersuite.js";
import { CryptoProvider } from "./crypto/provider.js";
import { GroupContextExtension } from "./extension.js";
import { KeyPackage, PrivateKeyPackage } from "./keyPackage.js";
import { LeafNodePatch } from "./leafNodePatch.js";
import { ProtocolVersionName } from "./protocolVersion.js";
import { RatchetTree } from "./ratchetTree.js";
import { Welcome } from "./welcome.js";
import type { MlsContext } from "./mlsContext.js";
/** @public */
export declare function reinitGroup(params: {
    context: MlsContext;
    state: ClientState;
    groupId: Uint8Array;
    version: ProtocolVersionName;
    cipherSuite: CiphersuiteName;
    extensions?: GroupContextExtension[];
}): Promise<CreateCommitResult>;
/** @public */
export declare function reinitCreateNewGroup(params: {
    context: MlsContext;
    state: ClientState;
    keyPackage: KeyPackage;
    privateKeyPackage: PrivateKeyPackage;
    memberKeyPackages: KeyPackage[];
    groupId: Uint8Array;
    cipherSuite: CiphersuiteName;
    extensions?: GroupContextExtension[];
    provider?: CryptoProvider;
    ratchetTreeExtension?: boolean;
    wireAsPublicMessage?: boolean;
    leafNodePatch?: LeafNodePatch;
}): Promise<CreateCommitResult>;
/** @public */
export declare function branchGroup(params: {
    context: MlsContext;
    state: ClientState;
    keyPackage: KeyPackage;
    privateKeyPackage: PrivateKeyPackage;
    memberKeyPackages: KeyPackage[];
    newGroupId: Uint8Array;
    extensions?: GroupContextExtension[];
    ratchetTreeExtension?: boolean;
    wireAsPublicMessage?: boolean;
    leafNodePatch?: LeafNodePatch;
}): Promise<CreateCommitResult>;
/** @public */
export declare function joinGroupFromBranch(params: {
    context: MlsContext;
    oldState: ClientState;
    welcome: Welcome;
    keyPackage: KeyPackage;
    privateKeyPackage: PrivateKeyPackage;
    ratchetTree?: RatchetTree;
}): Promise<ClientState>;
/** @public */
export declare function joinGroupFromReinit(params: {
    context: MlsContext;
    suspendedState: ClientState;
    welcome: Welcome;
    keyPackage: KeyPackage;
    privateKeyPackage: PrivateKeyPackage;
    ratchetTree?: RatchetTree;
    provider?: CryptoProvider;
}): Promise<ClientState>;
