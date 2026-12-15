import { createGroup, joinGroupInternal } from "./clientState.js";
import { createCommit, createCommitInternal } from "./createCommit.js";
import { ciphersuites } from "./crypto/ciphersuite.js";
import { getCiphersuiteImpl } from "./crypto/getCiphersuiteImpl.js";
import { defaultCryptoProvider } from "./crypto/implementation/default/provider.js";
import { UsageError, ValidationError } from "./mlsError.js";
import { pskTypes, resumptionPSKUsages } from "./presharedkey.js";
import { defaultProposalTypes } from "./defaultProposalType.js";
import { protocolVersions } from "./protocolVersion.js";
import { credentialEquals } from "./credential.js";
import { nodeTypes } from "./nodeType.js";
import { chunk } from "./util/array.js";
/** @public */
export async function reinitGroup(params) {
    const { context, state, groupId, version, cipherSuite, extensions } = params;
    const cs = context.cipherSuite;
    const authService = context.authService;
    const reinitProposal = {
        proposalType: defaultProposalTypes.reinit,
        reinit: {
            groupId,
            version: protocolVersions[version],
            cipherSuite: ciphersuites[cipherSuite],
            extensions: extensions ?? [],
        },
    };
    return createCommit({
        context: { ...context, cipherSuite: cs, authService },
        state,
        extraProposals: [reinitProposal],
    });
}
/** @public */
export async function reinitCreateNewGroup(params) {
    const { context, state, keyPackage, privateKeyPackage, memberKeyPackages, groupId, cipherSuite, extensions, provider, ratchetTreeExtension, wireAsPublicMessage, leafNodePatch, } = params;
    const authService = context.authService;
    const cs = await getCiphersuiteImpl(cipherSuite, provider ?? defaultCryptoProvider);
    const newGroup = await createGroup({
        context: { ...context, cipherSuite: cs },
        groupId,
        keyPackage,
        privateKeyPackage,
        extensions,
    });
    const addProposals = memberKeyPackages.map((kp) => ({
        proposalType: defaultProposalTypes.add,
        add: { keyPackage: kp },
    }));
    const psk = makeResumptionPsk(state, resumptionPSKUsages.reinit, cs);
    const resumptionPsk = {
        proposalType: defaultProposalTypes.psk,
        psk: {
            preSharedKeyId: psk.id,
        },
    };
    return createCommitInternal({
        context: { ...context, cipherSuite: cs, authService },
        state: newGroup,
        resumingFromState: state,
        extraProposals: [...addProposals, resumptionPsk],
        ratchetTreeExtension,
        wireAsPublicMessage,
        leafNodePatch,
    });
}
function makeResumptionPsk(state, usage, cs) {
    const secret = state.keySchedule.resumptionPsk;
    const pskNonce = cs.rng.randomBytes(cs.kdf.size);
    const psk = {
        pskEpoch: state.groupContext.epoch,
        pskGroupId: state.groupContext.groupId,
        psktype: pskTypes.resumption,
        pskNonce,
        usage,
    };
    return { id: psk, secret };
}
/** @public */
export async function branchGroup(params) {
    const { context, state, keyPackage, privateKeyPackage, memberKeyPackages, newGroupId, extensions, ratchetTreeExtension, wireAsPublicMessage, leafNodePatch, } = params;
    const cs = context.cipherSuite;
    const authService = context.authService;
    const resumptionPsk = makeResumptionPsk(state, resumptionPSKUsages.branch, cs);
    const newGroup = await createGroup({
        context: { ...context, cipherSuite: cs, authService },
        groupId: newGroupId,
        keyPackage,
        privateKeyPackage,
        extensions: extensions ?? state.groupContext.extensions,
    });
    const addMemberProposals = memberKeyPackages.map((kp) => ({
        proposalType: defaultProposalTypes.add,
        add: {
            keyPackage: kp,
        },
    }));
    const branchPskProposal = {
        proposalType: defaultProposalTypes.psk,
        psk: {
            preSharedKeyId: resumptionPsk.id,
        },
    };
    return createCommitInternal({
        context: { ...context, cipherSuite: cs, authService },
        state: newGroup,
        resumingFromState: state,
        extraProposals: [...addMemberProposals, branchPskProposal],
        ratchetTreeExtension,
        wireAsPublicMessage,
        leafNodePatch,
    });
}
/** @public */
export async function joinGroupFromBranch(params) {
    const context = params.context;
    const oldState = params.oldState;
    const result = await joinGroupInternal({
        context,
        welcome: params.welcome,
        keyPackage: params.keyPackage,
        privateKeys: params.privateKeyPackage,
        ratchetTree: params.ratchetTree,
        resumingFromState: oldState,
        expectedResumptionPskUsage: resumptionPSKUsages.branch,
    });
    if (result.state.groupContext.version !== oldState.groupContext.version)
        throw new ValidationError("Version mismatch");
    if (result.state.groupContext.cipherSuite !== oldState.groupContext.cipherSuite)
        throw new ValidationError("Ciphersuite mismatch");
    const oldLeaves = oldState.ratchetTree.filter((node) => node?.nodeType === nodeTypes.leaf);
    const newLeaves = result.state.ratchetTree.filter((node) => node?.nodeType === nodeTypes.leaf);
    const knownMatches = [];
    const unmatchedCredentials = [];
    for (const node of newLeaves) {
        const credential = { credential: node.leaf.credential, signaturePublicKey: node.leaf.signaturePublicKey };
        const old = oldLeaves.find((old) => credentialEquals(node.leaf.credential, old.leaf.credential));
        if (old === undefined)
            unmatchedCredentials.push(credential);
        else {
            knownMatches.push({
                ...credential,
                oldCredential: { credential: old.leaf.credential, signaturePublicKey: old.leaf.signaturePublicKey },
            });
        }
    }
    const authService = context.authService;
    if (knownMatches.length > 0) {
        const authenticated = await authService.validateCredentialBatch(chunk(knownMatches, authService.batchSize));
        if (authenticated.kind === "error")
            unmatchedCredentials.push(...knownMatches);
    }
    // Find an original member whose identity the AS accepts as a predecessor for each remaining credential.
    for (const credential of unmatchedCredentials) {
        let matched = false;
        for (const old of oldLeaves) {
            const authenticated = await authService.validateCredentialBatch([
                [
                    {
                        ...credential,
                        oldCredential: { credential: old.leaf.credential, signaturePublicKey: old.leaf.signaturePublicKey },
                    },
                ],
            ]);
            if (authenticated.kind === "ok") {
                matched = true;
                break;
            }
        }
        if (!matched)
            throw new ValidationError("Branch contains a member not present in the original group");
    }
    return result.state;
}
/** @public */
export async function joinGroupFromReinit(params) {
    const context = params.context;
    const suspendedState = params.suspendedState;
    if (suspendedState.groupActiveState.kind !== "suspendedPendingReinit")
        throw new UsageError("Cannot reinit because no init proposal found in last commit");
    const provider = params.provider ?? defaultCryptoProvider;
    const cs = await provider.getCiphersuiteImpl(suspendedState.groupActiveState.reinit.cipherSuite);
    const result = await joinGroupInternal({
        context: { ...context, cipherSuite: cs },
        welcome: params.welcome,
        keyPackage: params.keyPackage,
        privateKeys: params.privateKeyPackage,
        ratchetTree: params.ratchetTree,
        resumingFromState: suspendedState,
        expectedResumptionPskUsage: resumptionPSKUsages.reinit,
    });
    return result.state;
}
