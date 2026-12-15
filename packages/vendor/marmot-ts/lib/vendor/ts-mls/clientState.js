import { makeProposalRef } from "./authenticatedContent.js";
import { extensionsEqual, extensionsSupportedByCapabilities, findExtension, isExternalSendersExtension, isRequiredCapabilitiesExtension, } from "./extension.js";
import { createConfirmationTag } from "./framedContent.js";
import { groupContextDecoder, groupContextEncoder } from "./groupContext.js";
import { ratchetTreeFromExtension, verifyGroupInfoConfirmationTag, verifyGroupInfoSignature, } from "./groupInfo.js";
import { makeKeyPackageRef } from "./keyPackage.js";
import { keyScheduleDecoder, deriveKeySchedule, initializeKeySchedule, keyScheduleEncoder, } from "./keySchedule.js";
import { pskIdEncoder, pskTypes, resumptionPSKUsages } from "./presharedkey.js";
import { ratchetTreeDecoder, findBlankLeafNodeIndexOrExtend, findLeafIndex, ratchetTreeEncoder, addLeafNodeMutable, removeLeafNodeMutable, updateLeafNodeMutable, } from "./ratchetTree.js";
import { appendSecretTreeValues, createSecretTree, secretTreeDecoder, secretTreeEncoder, } from "./secretTree.js";
import { createConfirmedHash, createInterimHash } from "./transcriptHash.js";
import { treeHashRoot } from "./treeHash.js";
import { leafToNodeIndex, leafWidth, nodeToLeafIndex, toLeafIndex } from "./treemath.js";
import { wireformats } from "./wireformat.js";
import { proposalOrRefTypes } from "./proposalOrRefType.js";
import { isAppDataUpdateProposal, isDefaultProposal, isSelfRemoveProposal, } from "./proposal.js";
import { defaultProposalTypes } from "./defaultProposalType.js";
import { applyAppDataUpdates, appDataUpdateProposalType } from "./appDataUpdate.js";
import { pathToRoot } from "./pathSecrets.js";
import { privateKeyPathDecoder, mergePrivateKeyPaths, privateKeyPathEncoder, toPrivateKeyPath, } from "./privateKeyPath.js";
import { addUnappliedProposal, unappliedProposalsEncoder, unappliedProposalsDecoder, } from "./unappliedProposals.js";
import { accumulatePskSecret, validatePskId } from "./pskIndex.js";
import { getSenderLeafNodeIndex } from "./sender.js";
import { addToMap } from "./util/addToMap.js";
import { bytesToBase64, zeroOutUint8Array } from "./util/byteArray.js";
import { constantTimeEqual } from "./util/constantTimeCompare.js";
import { CryptoVerificationError, CodecError, InternalError, UsageError, ValidationError, AuthenticationError, } from "./mlsError.js";
import { nodeTypes } from "./nodeType.js";
import { protocolVersions } from "./protocolVersion.js";
import { firstCommonAncestor } from "./updatePath.js";
import { decryptGroupInfo, decryptGroupSecrets } from "./welcome.js";
import { resolveClientConfig } from "./clientConfig.js";
import { contramapBufferEncoders, encode } from "./codec/tlsEncoder.js";
import { bigintMapEncoder, bigintMapDecoder, varLenDataDecoder, varLenDataEncoder, varLenTypeDecoder, varLenTypeEncoder, } from "./codec/variableLength.js";
import { optionalDecoder, optionalEncoder } from "./codec/optional.js";
import { groupActiveStateDecoder, groupActiveStateEncoder } from "./groupActiveState.js";
import { epochReceiverDataDecoder, epochReceiverDataEncoder } from "./epochReceiverData.js";
import { mapDecoders } from "./codec/tlsDecoder.js";
import { deriveSecret } from "./crypto/kdf.js";
import { throwIfDefined, validateReinit, validateRatchetTree, validateExternalSenders, validateAppDataUpdateProposals, } from "./validation.js";
import { defaultExtensionTypes } from "./defaultExtensionType.js";
import { validateProposalsExtractAuthIndices, authenticateCredentials, validateProposalsAgainstFullTree, } from "./validationTreeContext.js";
import { supportsNonDefaultProposalType } from "./validationStructural.js";
import { getLeafNode } from "./getLeafNodeAt.js";
/** @public */
export const publicGroupStateEncoder = contramapBufferEncoders([groupContextEncoder, ratchetTreeEncoder], (state) => [state.groupContext, state.ratchetTree]);
const treeHashCacheEncoder = varLenTypeEncoder(optionalEncoder(varLenDataEncoder));
const treeHashCacheDecoder = varLenTypeDecoder(optionalDecoder(varLenDataDecoder));
/** @public */
export const groupStateEncoder = contramapBufferEncoders([
    keyScheduleEncoder,
    secretTreeEncoder,
    privateKeyPathEncoder,
    varLenDataEncoder,
    unappliedProposalsEncoder,
    varLenDataEncoder,
    bigintMapEncoder(epochReceiverDataEncoder),
    groupActiveStateEncoder,
    treeHashCacheEncoder,
], (state) => [
    state.keySchedule,
    state.secretTree,
    state.privatePath,
    state.signaturePrivateKey,
    state.unappliedProposals,
    state.confirmationTag,
    state.historicalReceiverData,
    state.groupActiveState,
    state.treeHashCache,
]);
/** @public */
export const clientStateEncoder = contramapBufferEncoders([publicGroupStateEncoder, groupStateEncoder], (state) => [state, state]);
/** @public */
export const publicGroupStateDecoder = mapDecoders([groupContextDecoder, ratchetTreeDecoder], (groupContext, ratchetTree) => ({
    groupContext,
    ratchetTree,
}));
/** @public */
export const groupStateDecoder = mapDecoders([
    keyScheduleDecoder,
    secretTreeDecoder,
    privateKeyPathDecoder,
    varLenDataDecoder,
    unappliedProposalsDecoder,
    varLenDataDecoder,
    bigintMapDecoder(epochReceiverDataDecoder),
    groupActiveStateDecoder,
    treeHashCacheDecoder,
], (keySchedule, secretTree, privatePath, signaturePrivateKey, unappliedProposals, confirmationTag, historicalReceiverData, groupActiveState, treeHashCache) => ({
    keySchedule,
    secretTree,
    privatePath,
    signaturePrivateKey,
    unappliedProposals,
    confirmationTag,
    historicalReceiverData,
    groupActiveState,
    treeHashCache,
}));
/** @public */
export const clientStateDecoder = mapDecoders([publicGroupStateDecoder, groupStateDecoder], (publicState, state) => ({
    ...publicState,
    ...state,
}));
/** @public */
export function getOwnLeafNode(state) {
    const idx = leafToNodeIndex(toLeafIndex(state.privatePath.leafIndex));
    const leaf = state.ratchetTree[idx];
    if (leaf?.nodeType !== nodeTypes.leaf)
        throw new InternalError("Expected leaf node");
    return leaf.leaf;
}
/** @public */
export function getLeafNodeAt(state, leafIndex) {
    return getLeafNode(state.ratchetTree, toLeafIndex(leafIndex));
}
/** @public */
export function getOwnSignatureKeyPair(state) {
    return {
        signKey: state.signaturePrivateKey,
        publicKey: getOwnLeafNode(state).signaturePublicKey,
    };
}
/** @public */
export function getGroupMembers(state) {
    return extractFromGroupMembers(state, () => false, (l) => l);
}
export function extractFromGroupMembers(state, exclude, map) {
    const recipients = [];
    for (const node of state.ratchetTree) {
        if (node?.nodeType === nodeTypes.leaf && !exclude(node.leaf)) {
            recipients.push(map(node.leaf));
        }
    }
    return recipients;
}
export function checkCanSendApplicationMessages(state) {
    if (Object.keys(state.unappliedProposals).length !== 0)
        throw new UsageError("Cannot send application message with unapplied proposals");
    checkCanSendHandshakeMessages(state);
}
export function checkCanSendHandshakeMessages(state) {
    if (state.groupActiveState.kind === "suspendedPendingReinit")
        throw new UsageError("Cannot send messages while Group is suspended pending reinit");
    else if (state.groupActiveState.kind === "removedFromGroup")
        throw new UsageError("Cannot send messages after being removed from group");
}
function extractAppDataUpdates(allProposals) {
    return allProposals.flatMap(({ proposal }) => (isAppDataUpdateProposal(proposal) ? [proposal.appDataUpdate] : []));
}
function preprocessProposals(proposals, updatePath, committerLeafIndex, tree, unappliedProposals, sentByClient) {
    const adds = new Array();
    const leafChanges = new Map();
    const removals = new Set();
    const selfRemovals = new Set();
    const psks = new Array();
    const pskIds = new Set();
    const allProposals = new Array();
    const nonDefaultProposalTypes = new Set();
    let gce;
    let externalInit;
    let reinit;
    let hasReferences = false;
    function handleProposal(proposal, inline, senderLeafIndex) {
        if (isDefaultProposal(proposal)) {
            switch (proposal.proposalType) {
                case defaultProposalTypes.add:
                    adds.push({ keyPackage: proposal.add.keyPackage, authenticated: !inline, sentByClient });
                    break;
                case defaultProposalTypes.update: {
                    if (inline) {
                        throw new ValidationError("Committer can't update themselves via proposal");
                    }
                    if (senderLeafIndex === undefined)
                        throw new Error("Can't apply update proposal from unknown sender?");
                    const leafIndex = toLeafIndex(senderLeafIndex);
                    const leaf = getLeafNode(tree, leafIndex);
                    checkLeafTarget(leafIndex, committerLeafIndex, leafChanges, removals);
                    leafChanges.set(leafIndex, {
                        oldLeafNode: leaf,
                        newLeafNode: proposal.update.leafNode,
                        authenticated: true,
                    });
                    break;
                }
                case defaultProposalTypes.remove: {
                    if (inline && proposal.remove.removed === committerLeafIndex) {
                        throw new ValidationError("Commiter can't remove themselves via inline proposal");
                    }
                    const removedIndex = toLeafIndex(proposal.remove.removed);
                    if (tree[leafToNodeIndex(removedIndex)] === undefined) {
                        throw new ValidationError("Remove Proposal cannot target empty leaf");
                    }
                    checkLeafTarget(removedIndex, committerLeafIndex, leafChanges, removals);
                    removals.add(removedIndex);
                    break;
                }
                case defaultProposalTypes.psk: {
                    const asString = bytesToBase64(encode(pskIdEncoder, proposal.psk.preSharedKeyId));
                    if (pskIds.has(asString))
                        throw new ValidationError("Commit cannot contain multiple PreSharedKey proposals that reference the same PreSharedKeyID");
                    pskIds.add(asString);
                    psks.push(proposal.psk);
                    break;
                }
                case defaultProposalTypes.group_context_extensions: {
                    if (gce !== undefined)
                        throw new ValidationError("Commit cannot contain multiple GroupContextExtension Proposals");
                    else
                        gce = { groupContextExtensions: proposal.groupContextExtensions, inline };
                    break;
                }
                case defaultProposalTypes.reinit: {
                    if (reinit !== undefined)
                        throw new ValidationError("Commit cannot contain multiple reinit Proposals");
                    reinit = proposal.reinit;
                    break;
                }
                case defaultProposalTypes.external_init: {
                    if (externalInit !== undefined)
                        throw new ValidationError("Commit cannot contain multiple external_init Proposals");
                    externalInit = proposal.externalInit;
                    break;
                }
            }
        }
        else {
            nonDefaultProposalTypes.add(proposal.proposalType);
            if (isSelfRemoveProposal(proposal))
                handleSelfRemove(inline, senderLeafIndex);
        }
    }
    // self_remove (draft-ietf-mls-extensions) has an empty body: the leaving member
    // is the proposal's sender, so it must be committed by reference by another
    // member. The sender's leaf is removed exactly like a Remove proposal target
    function handleSelfRemove(inline, senderLeafIndex) {
        if (inline || senderLeafIndex === undefined || senderLeafIndex === committerLeafIndex)
            throw new ValidationError("self_remove proposal must be committed by reference by another member");
        const leafIndex = toLeafIndex(senderLeafIndex);
        if (tree[leafToNodeIndex(leafIndex)] === undefined)
            throw new ValidationError("self_remove proposal targets an empty leaf node");
        if (selfRemovals.has(leafIndex))
            throw new ValidationError("Commit cannot contain multiple self_remove proposals for the same leaf");
        selfRemovals.add(leafIndex);
        if (leafChanges.has(leafIndex) || removals.has(leafIndex))
            throw new ValidationError("Commit cannot contain a self_remove and a remove/update for the same leaf");
        removals.add(leafIndex);
    }
    for (const proposal of proposals) {
        if (proposal.proposalOrRefType === proposalOrRefTypes.proposal) {
            handleProposal(proposal.proposal, true);
            allProposals.push({ proposal: proposal.proposal, senderLeafIndex: committerLeafIndex, authenticated: false });
        }
        else {
            const base64 = bytesToBase64(proposal.reference);
            if (!Object.hasOwn(unappliedProposals, base64))
                throw new ValidationError("Could not find proposal with supplied reference");
            const p = unappliedProposals[base64];
            hasReferences = true;
            handleProposal(p.proposal, false, p.senderLeafIndex);
            allProposals.push({ ...p, authenticated: true });
        }
    }
    if (externalInit !== undefined) {
        if (nonDefaultProposalTypes.size > 0)
            throw new ValidationError("ExternalInit cannot have non-default proposals");
        if (removals.size > 1)
            throw new ValidationError("ExternalInit can only have up to one Remove proposal");
        if (adds.length > 0)
            throw new ValidationError("ExternalInit cannot have Add Proposal");
        if (leafChanges.size > 0)
            throw new ValidationError("ExternalInit cannot have Update Proposal");
        if (gce !== undefined)
            throw new ValidationError("ExternalInit cannot have GroupContextExtensions Proposal");
        if (reinit !== undefined)
            throw new ValidationError("ExternalInit cannot have Reinit proposal");
        if (hasReferences)
            throw new ValidationError("ExternalInit cannot have proposal references");
        if (committerLeafIndex !== undefined)
            throw new ValidationError("ExternalInit cannot come from a member commit");
        const remove = removals.values().next().value;
        const availableLeafIndex = nodeToLeafIndex(findBlankLeafNodeIndexOrExtend(tree));
        const externalCommiterLeafIndex = remove === undefined ? availableLeafIndex : toLeafIndex(Math.min(availableLeafIndex, remove));
        if (updatePath === undefined) {
            throw new ValidationError("ExternalInit must have an UpdatePath?");
        }
        const leafChange = {
            newLeafNode: updatePath.path.leafNode,
            authenticated: updatePath.authenticated,
            oldLeafNode: undefined,
        };
        if (remove !== undefined) {
            const removeNodeIndex = leafToNodeIndex(remove);
            const oldLeafNode = tree[removeNodeIndex];
            if (oldLeafNode === undefined || oldLeafNode.nodeType === nodeTypes.parent) {
                throw new InternalError("Found parent node in leaf Node position");
            }
            leafChange["oldLeafNode"] = oldLeafNode.leaf;
        }
        leafChanges.set(externalCommiterLeafIndex, leafChange);
        const leafValidation = {
            adds,
            leafChanges,
            removals,
            groupContextExtensions: undefined,
        };
        return {
            kind: "externalInit",
            externalInit,
            committerLeafIndex: externalCommiterLeafIndex,
            leafValidation,
            psks,
            allProposals,
        };
    }
    if (committerLeafIndex === undefined) {
        throw new ValidationError("Member commit must have a commiter leafIndex");
    }
    if (updatePath !== undefined) {
        const oldLeafNode = tree[leafToNodeIndex(committerLeafIndex)];
        if (oldLeafNode?.nodeType === nodeTypes.parent) {
            throw new InternalError("Found parent node in leaf position");
        }
        leafChanges.set(committerLeafIndex, {
            newLeafNode: updatePath.path.leafNode,
            oldLeafNode: oldLeafNode?.leaf,
            authenticated: updatePath.authenticated,
        });
    }
    if (reinit !== undefined) {
        if (proposals.length > 1) {
            throw new ValidationError("Reinit cannot contain any other proposals");
        }
        const leafValidation = {
            leafChanges,
            adds: [],
            removals: new Set(),
            groupContextExtensions: undefined,
        };
        return { kind: "reinit", reinit, committerLeafIndex, leafValidation, allProposals };
    }
    const groupContextExtensions = gce !== undefined ? parseGce(gce.groupContextExtensions, !gce.inline) : undefined;
    const leafValidation = {
        adds,
        leafChanges,
        removals,
        groupContextExtensions,
        nonDefaultProposalTypes,
    };
    return { kind: "memberCommit", committerLeafIndex, psks, leafValidation, allProposals };
}
function checkLeafTarget(leafIndex, committerLeafIndex, leafChanges, removals) {
    if (leafIndex === committerLeafIndex) {
        throw new ValidationError("Commit cannot update or remove the committer via a proposal");
    }
    if (leafChanges.has(leafIndex) || removals.has(leafIndex)) {
        throw new ValidationError("Commit cannot contain multiple update and/or remove proposals " + "that apply to the same leaf");
    }
}
function parseGce(gce, authenticated) {
    const seen = new Set();
    let newExternalSenders = undefined;
    let newRequiredCapabilities = undefined;
    for (const extension of gce.extensions) {
        if (seen.has(extension.extensionType)) {
            throw new ValidationError(`Duplicate extension type: ${extension.extensionType}`);
        }
        seen.add(extension.extensionType);
        if (isExternalSendersExtension(extension)) {
            newExternalSenders = extension.extensionData;
        }
        else if (isRequiredCapabilitiesExtension(extension)) {
            newRequiredCapabilities = extension.extensionData;
        }
    }
    return { groupContextExtensions: gce.extensions, authenticated, newExternalSenders, newRequiredCapabilities };
}
export async function applyProposals(state, mutableTree, updatePath, proposals, committerLeafIndex, pskSearch, clientConfig, authService, sentByClient, cs, isResumption = false) {
    const existingRequiredCapabilities = findExtension(defaultExtensionTypes.required_capabilities, state.groupContext.extensions);
    const processedProposals = preprocessProposals(proposals, updatePath !== undefined ? { path: updatePath, authenticated: false } : undefined, committerLeafIndex, mutableTree, state.unappliedProposals, sentByClient);
    const zeroes = new Uint8Array(cs.kdf.size);
    const pskIds = processedProposals.kind === "reinit" ? [] : processedProposals.psks.map((p) => p.preSharedKeyId);
    const updatedPskSecret = await accumulatePskSecret(pskIds, pskSearch, cs, zeroes, isResumption);
    const requiredCapabilities = processedProposals.leafValidation.groupContextExtensions === undefined
        ? existingRequiredCapabilities
        : processedProposals.leafValidation.groupContextExtensions.newRequiredCapabilities;
    const authIndices = await validateProposalsExtractAuthIndices(processedProposals.leafValidation, updatePath?.nodes, requiredCapabilities, state.groupContext, processedProposals.leafValidation.groupContextExtensions?.groupContextExtensions ?? state.groupContext.extensions, clientConfig, authService.batchSize, cs.signature);
    throwIfDefined(validateProposalsAgainstFullTree(mutableTree, authIndices.treeIndexes, processedProposals.leafValidation, clientConfig.keyPackageEqualityConfig, processedProposals.leafValidation.removals, processedProposals.leafValidation.groupContextExtensions));
    if (authIndices.authInput.length > 0) {
        const authResult = await authenticateCredentials(authIndices.authInput, authService);
        if (authResult.kind === "error") {
            throw new AuthenticationError(authResult.error);
        }
    }
    const gceExtensions = processedProposals.leafValidation.groupContextExtensions?.groupContextExtensions;
    // AppDataUpdate proposals are applied after all other proposals, on top of the
    // (possibly GroupContextExtensions-updated) extensions. External commits and
    // reinit commits cannot contain them (rejected in preprocessProposals)
    let newExtensions = gceExtensions;
    if (processedProposals.kind === "memberCommit") {
        throwIfDefined(validateAppDataUpdateProposals(processedProposals.allProposals, gceExtensions, state.groupContext.extensions));
        const appDataUpdates = extractAppDataUpdates(processedProposals.allProposals);
        if (appDataUpdates.length > 0)
            newExtensions = applyAppDataUpdates(gceExtensions ?? state.groupContext.extensions, appDataUpdates, clientConfig.appDataUpdateCallback);
    }
    const { addedLeafNodes, updatedLeaves, removedLeaves } = applyTreeMutations(mutableTree, processedProposals);
    const selfRemoved = processedProposals.leafValidation.removals.has(toLeafIndex(state.privatePath.leafIndex));
    const needsUpdatePath = processedProposals.allProposals.length === 0 ||
        processedProposals.allProposals.some(({ proposal }) => {
            const t = proposal.proposalType;
            return (t !== defaultProposalTypes.add &&
                t !== defaultProposalTypes.psk &&
                t !== defaultProposalTypes.reinit &&
                t !== appDataUpdateProposalType);
        });
    const proposalsData = await deriveProposalsData(processedProposals, cs, state, mutableTree, addedLeafNodes, newExtensions);
    return {
        pskSecret: updatedPskSecret,
        additionalResult: proposalsData,
        pskIds,
        needsUpdatePath,
        selfRemoved,
        allProposals: processedProposals.allProposals,
        updatedLeaves,
        removedLeaves,
    };
}
async function deriveProposalsData(proposals, cs, state, mutableTree, addedLeafNodes, newExtensions) {
    if (proposals.kind === "externalInit") {
        const externalKeyPair = await cs.hpke.deriveKeyPair(state.keySchedule.externalSecret);
        const externalInitSecret = await importSecret(await cs.hpke.exportPrivateKey(externalKeyPair.privateKey), proposals.externalInit.kemOutput, cs);
        return {
            kind: "externalCommit",
            externalInitSecret,
            newMemberLeafIndex: nodeToLeafIndex(findBlankLeafNodeIndexOrExtend(mutableTree)),
        };
        //12.4.3.2 External Commits MUST contain a path field (and is therefore a "full" Commit)
    }
    else if (proposals.kind === "reinit") {
        const reinit = proposals.reinit;
        throwIfDefined(validateReinit(proposals.reinit, state.groupContext));
        return {
            kind: "reinit",
            reinit,
        };
    }
    else {
        return {
            kind: "memberCommit",
            addedLeafNodes,
            extensions: newExtensions,
        };
    }
}
/** @public */
export function makePskIndex(state, externalPsks) {
    return {
        findPsk(preSharedKeyId) {
            if (preSharedKeyId.psktype === pskTypes.external) {
                return externalPsks[bytesToBase64(preSharedKeyId.pskId)];
            }
            if (state !== undefined && constantTimeEqual(preSharedKeyId.pskGroupId, state.groupContext.groupId)) {
                if (preSharedKeyId.pskEpoch === state.groupContext.epoch)
                    return state.keySchedule.resumptionPsk;
                else
                    return state.historicalReceiverData.get(preSharedKeyId.pskEpoch)?.resumptionPsk;
            }
        },
    };
}
export async function nextEpochContext(groupContext, wireformat, content, signature, updatedTreeHash, confirmationTag, h) {
    const interimTranscriptHash = await createInterimHash(groupContext.confirmedTranscriptHash, confirmationTag, h);
    const newConfirmedHash = await createConfirmedHash(interimTranscriptHash, { wireformat: wireformats[wireformat], content, signature }, h);
    return {
        ...groupContext,
        epoch: groupContext.epoch + 1n,
        treeHash: updatedTreeHash,
        confirmedTranscriptHash: newConfirmedHash,
    };
}
/** @public */
export async function joinGroup(params) {
    const res = await joinGroupInternal(params);
    return res.state;
}
export async function joinGroupInternal(params) {
    const context = params.context;
    const welcome = params.welcome;
    const keyPackage = params.keyPackage;
    const privateKeys = params.privateKeys;
    const pskSearch = makePskIndex(params.resumingFromState, context.externalPsks ?? {});
    const authService = context.authService;
    const cs = context.cipherSuite;
    const clientConfig = resolveClientConfig(context.clientConfig);
    const ratchetTree = params.ratchetTree;
    const resumingFromState = params.resumingFromState;
    const keyPackageRef = await makeKeyPackageRef(keyPackage, cs.hash);
    const privKey = await cs.hpke.importPrivateKey(privateKeys.initPrivateKey);
    const groupSecrets = await decryptGroupSecrets(privKey, keyPackageRef, welcome, cs.hpke);
    if (groupSecrets === undefined)
        throw new CodecError("Could not decode group secrets");
    const resumptionPsk = groupSecrets.psks.find((id) => id.psktype === pskTypes.resumption);
    if (params.expectedResumptionPskUsage !== undefined) {
        if (resumptionPsk === undefined)
            throw new ValidationError("Missing required resumption PSK");
        if (resumptionPsk.usage !== params.expectedResumptionPskUsage)
            throw new ValidationError("Resumption PSK usage mismatch");
    }
    const zeroes = new Uint8Array(cs.kdf.size);
    const pskSecret = await accumulatePskSecret(groupSecrets.psks, pskSearch, cs, zeroes, resumingFromState !== undefined);
    const gi = await decryptGroupInfo(welcome, groupSecrets.joinerSecret, pskSecret, cs);
    if (gi === undefined)
        throw new CodecError("Could not decode group info");
    if (resumptionPsk !== undefined) {
        if (resumingFromState === undefined)
            throw new ValidationError("No prior state passed for resumption");
        if (resumptionPsk.pskEpoch !== resumingFromState.groupContext.epoch)
            throw new ValidationError("Epoch mismatch");
        if (!constantTimeEqual(resumptionPsk.pskGroupId, resumingFromState.groupContext.groupId))
            throw new ValidationError("old groupId mismatch");
        if (gi.groupContext.epoch !== 1n)
            throw new ValidationError("Resumption must be started at epoch 1");
        if (resumptionPsk.usage === resumptionPSKUsages.reinit) {
            if (resumingFromState.groupActiveState.kind !== "suspendedPendingReinit")
                throw new ValidationError("Found reinit psk but no old suspended clientState");
            if (!constantTimeEqual(resumingFromState.groupActiveState.reinit.groupId, gi.groupContext.groupId))
                throw new ValidationError("new groupId mismatch");
            if (resumingFromState.groupActiveState.reinit.version !== gi.groupContext.version)
                throw new ValidationError("Version mismatch");
            if (resumingFromState.groupActiveState.reinit.cipherSuite !== gi.groupContext.cipherSuite)
                throw new ValidationError("Ciphersuite mismatch");
            if (!extensionsEqual(resumingFromState.groupActiveState.reinit.extensions, gi.groupContext.extensions))
                throw new ValidationError("Extensions mismatch");
        }
    }
    const allExtensionsSupported = extensionsSupportedByCapabilities(gi.groupContext.extensions, keyPackage.leafNode.capabilities);
    if (!allExtensionsSupported)
        throw new UsageError("client does not support every extension in the GroupContext");
    const tree = ratchetTreeFromExtension(gi) ?? ratchetTree;
    if (tree === undefined)
        throw new UsageError("No RatchetTree passed and no ratchet_tree extension");
    const signerNode = tree[leafToNodeIndex(toLeafIndex(gi.signer))];
    if (signerNode === undefined) {
        throw new ValidationError("Could not find signer leafNode");
    }
    if (signerNode.nodeType === nodeTypes.parent)
        throw new ValidationError("Expected non blank leaf node");
    const groupInfoSignatureVerified = await verifyGroupInfoSignature(gi, signerNode.leaf.signaturePublicKey, cs.signature);
    if (!groupInfoSignatureVerified)
        throw new CryptoVerificationError("Could not verify groupInfo signature");
    if (gi.groupContext.cipherSuite !== keyPackage.cipherSuite)
        throw new ValidationError("cipher suite in the GroupInfo does not match the cipher_suite in the KeyPackage");
    const treeHashCache = [];
    throwIfDefined(await validateRatchetTree(tree, gi.groupContext, clientConfig.lifetimeConfig, authService, gi.groupContext.treeHash, cs, treeHashCache));
    const newLeaf = findLeafIndex(tree, keyPackage.leafNode);
    if (newLeaf === undefined)
        throw new ValidationError("Could not find own leaf when processing welcome");
    const privateKeyPath = {
        leafIndex: newLeaf,
        privateKeys: { [leafToNodeIndex(newLeaf)]: privateKeys.hpkePrivateKey },
    };
    const ancestorNodeIndex = firstCommonAncestor(tree, newLeaf, toLeafIndex(gi.signer));
    const updatedPkp = groupSecrets.pathSecret === undefined
        ? privateKeyPath
        : mergePrivateKeyPaths(await toPrivateKeyPath(await pathToRoot(tree, ancestorNodeIndex, groupSecrets.pathSecret, cs.kdf), newLeaf, cs, tree), privateKeyPath);
    const [keySchedule, encryptionSecret] = await deriveKeySchedule(groupSecrets.joinerSecret, pskSecret, gi.groupContext, cs.kdf);
    const confirmationTagVerified = await verifyGroupInfoConfirmationTag(gi, groupSecrets.joinerSecret, pskSecret, cs);
    if (!confirmationTagVerified)
        throw new CryptoVerificationError("Could not verify confirmation tag");
    const secretTree = createSecretTree(leafWidth(tree.length), encryptionSecret);
    zeroOutUint8Array(groupSecrets.joinerSecret);
    return {
        state: {
            groupContext: gi.groupContext,
            ratchetTree: tree,
            privatePath: updatedPkp,
            signaturePrivateKey: privateKeys.signaturePrivateKey,
            confirmationTag: gi.confirmationTag,
            unappliedProposals: {},
            keySchedule,
            secretTree,
            historicalReceiverData: new Map(),
            groupActiveState: { kind: "active" },
            treeHashCache,
        },
        groupInfoExtensions: gi.extensions,
        groupInfo: gi,
    };
}
/** @public */
export async function joinGroupWithExtensions(params) {
    return joinGroupInternal(params);
}
/** @public */
export async function createGroup(params) {
    const { context, groupId, keyPackage, privateKeyPackage } = params;
    const extensions = params.extensions ?? [];
    const authService = context.authService;
    const cs = context.cipherSuite;
    const ratchetTree = [{ nodeType: nodeTypes.leaf, leaf: keyPackage.leafNode }];
    const privatePath = {
        leafIndex: 0,
        privateKeys: { [0]: privateKeyPackage.hpkePrivateKey },
    };
    const confirmedTranscriptHash = new Uint8Array();
    const groupContext = {
        version: protocolVersions.mls10,
        cipherSuite: cs.id,
        epoch: 0n,
        treeHash: await treeHashRoot(ratchetTree, cs.hash),
        groupId,
        extensions,
        confirmedTranscriptHash,
    };
    throwIfDefined(await validateExternalSenders(extensions, authService));
    const epochSecret = cs.rng.randomBytes(cs.kdf.size);
    const keySchedule = await initializeKeySchedule(epochSecret, cs.kdf);
    const confirmationTag = await createConfirmationTag(keySchedule.confirmationKey, confirmedTranscriptHash, cs.hash);
    const encryptionSecret = await deriveSecret(epochSecret, "encryption", cs.kdf);
    const secretTree = createSecretTree(1, encryptionSecret);
    zeroOutUint8Array(epochSecret);
    return {
        ratchetTree,
        keySchedule,
        secretTree,
        privatePath,
        signaturePrivateKey: privateKeyPackage.signaturePrivateKey,
        unappliedProposals: {},
        historicalReceiverData: new Map(),
        groupContext,
        confirmationTag,
        groupActiveState: { kind: "active" },
        treeHashCache: [],
    };
}
export async function exportSecret(publicKey, cs) {
    return cs.hpke.exportSecret(await cs.hpke.importPublicKey(publicKey), new TextEncoder().encode("MLS 1.0 external init secret"), cs.kdf.size, new Uint8Array());
}
async function importSecret(privateKey, kemOutput, cs) {
    return cs.hpke.importSecret(await cs.hpke.importPrivateKey(privateKey), new TextEncoder().encode("MLS 1.0 external init secret"), kemOutput, cs.kdf.size, new Uint8Array());
}
function applyTreeMutations(mutableTree, grouped) {
    const updatedLeaves = [];
    const removedLeaves = [];
    for (const [leafIndex, proposal] of grouped.leafValidation.leafChanges) {
        // The committer's leaf is applied with the UpdatePath but still counts as changed
        updatedLeaves.push(leafIndex);
        if (leafIndex !== grouped.committerLeafIndex) {
            updateLeafNodeMutable(mutableTree, proposal.newLeafNode, leafToNodeIndex(leafIndex));
        }
    }
    for (const removed of grouped.leafValidation.removals) {
        removeLeafNodeMutable(mutableTree, removed);
        removedLeaves.push(removed);
    }
    const addedLeafNodes = new Array(grouped.leafValidation.adds.length);
    for (const [index, add] of grouped.leafValidation.adds.entries()) {
        const leafNodeIndex = addLeafNodeMutable(mutableTree, add.keyPackage.leafNode);
        const leafIndex = nodeToLeafIndex(leafNodeIndex);
        addedLeafNodes[index] = [leafIndex, add.keyPackage];
        updatedLeaves.push(leafIndex);
    }
    return { addedLeafNodes, updatedLeaves, removedLeaves };
}
export async function processProposal(state, content, proposal, senderLeafIndex, clientConfig, authService, impl) {
    //Whenever a new credential is introduced in the group, it MUST be validated with the AS. In particular, at the following events in the protocol:
    //When a member receives an Add proposal adding a member to the group
    const requiredCapabilities = findExtension(defaultExtensionTypes.required_capabilities, state.groupContext.extensions);
    if (!isDefaultProposal(proposal) &&
        !supportsNonDefaultProposalType(proposal.proposalType, getOwnLeafNode(state).capabilities.proposals)) {
        throw new ValidationError(`Unsupported proposal type: ${proposal.proposalType}`);
    }
    if (isDefaultProposal(proposal)) {
        switch (proposal.proposalType) {
            case defaultProposalTypes.add:
                await validateAddProposal(proposal, state, requiredCapabilities, clientConfig, authService, impl);
                break;
            case defaultProposalTypes.psk:
                validatePskId(proposal.psk.preSharedKeyId, impl.kdf.size);
                break;
            case defaultProposalTypes.update:
                if (senderLeafIndex === undefined)
                    throw new ValidationError("Received an Update proposal from a non-member");
                await validateUpdateProposal(proposal, senderLeafIndex, requiredCapabilities, clientConfig, state.groupContext, state.ratchetTree, authService, impl);
                break;
            case defaultProposalTypes.group_context_extensions:
                await validateGroupContextExtensionProposal(proposal, state, clientConfig, authService, state.ratchetTree, impl);
                break;
        }
    }
    return saveProposal(state, content, proposal, impl.hash);
}
/**
 * Validates an AddProposal that is not part of a commit
 */
async function validateAddProposal(proposal, state, requiredCapabilities, clientConfig, authService, impl) {
    const validationInput = {
        adds: [{ authenticated: false, sentByClient: false, keyPackage: proposal.add.keyPackage }],
        leafChanges: new Map(),
        removals: new Set(),
        groupContextExtensions: undefined,
    };
    const authIndices = await validateProposalsExtractAuthIndices(validationInput, [], requiredCapabilities, state.groupContext, state.groupContext.extensions, clientConfig, authService.batchSize, impl.signature);
    throwIfDefined(validateProposalsAgainstFullTree(state.ratchetTree, authIndices.treeIndexes, validationInput, clientConfig.keyPackageEqualityConfig, new Set(), undefined));
    if (authIndices.authInput.length > 0) {
        const authResult = await authenticateCredentials(authIndices.authInput, authService);
        if (authResult.kind === "error") {
            throw new AuthenticationError(authResult.error);
        }
    }
}
/**
 * Validates an UpdateProposal that is not part of a commit
 */
async function validateUpdateProposal(proposal, senderLeafIndex, requiredCapabilities, clientConfig, groupContext, tree, authService, impl) {
    const oldLeafNode = getLeafNode(tree, senderLeafIndex);
    const validationInput = {
        adds: [],
        leafChanges: new Map([
            [senderLeafIndex, { oldLeafNode, newLeafNode: proposal.update.leafNode, authenticated: false }],
        ]),
        removals: new Set(),
        groupContextExtensions: undefined,
    };
    const authIndices = await validateProposalsExtractAuthIndices(validationInput, [], requiredCapabilities, groupContext, groupContext.extensions, clientConfig, authService.batchSize, impl.signature);
    throwIfDefined(validateProposalsAgainstFullTree(tree, authIndices.treeIndexes, validationInput, clientConfig.keyPackageEqualityConfig, new Set(), undefined));
    if (authIndices.authInput.length > 0) {
        const authResult = await authenticateCredentials(authIndices.authInput, authService);
        if (authResult.kind === "error") {
            throw new AuthenticationError(authResult.error);
        }
    }
}
/**
 * Validates an ProposalGroupContextExtensions that is not part of a commit
 */
async function validateGroupContextExtensionProposal(proposal, state, clientConfig, authService, tree, cs) {
    const gce = parseGce(proposal.groupContextExtensions, false);
    const validationInput = {
        adds: [],
        leafChanges: new Map(),
        groupContextExtensions: gce,
        removals: new Set(),
    };
    const authIndices = await validateProposalsExtractAuthIndices(validationInput, [], gce.newRequiredCapabilities, state.groupContext, gce.groupContextExtensions, clientConfig, authService.batchSize, cs.signature);
    throwIfDefined(validateProposalsAgainstFullTree(tree, authIndices.treeIndexes, validationInput, clientConfig.keyPackageEqualityConfig, new Set(), gce));
    if (authIndices.authInput.length > 0) {
        const authResult = await authenticateCredentials(authIndices.authInput, authService);
        if (authResult.kind === "error") {
            throw new AuthenticationError(authResult.error);
        }
    }
}
export async function saveProposal(state, content, proposal, h) {
    const ref = await makeProposalRef(content, h);
    return {
        ...state,
        unappliedProposals: addUnappliedProposal(ref, state.unappliedProposals, proposal, getSenderLeafNodeIndex(content.content.sender)),
    };
}
export function addHistoricalReceiverData(state, clientConfig) {
    const withNew = addToMap(state.historicalReceiverData, state.groupContext.epoch, {
        secretTree: state.secretTree,
        ratchetTree: state.ratchetTree,
        senderDataSecret: state.keySchedule.senderDataSecret,
        groupContext: state.groupContext,
        resumptionPsk: state.keySchedule.resumptionPsk,
    });
    const epochs = [...withNew.keys()];
    const result = epochs.length >= clientConfig.keyRetentionConfig.retainKeysForEpochs
        ? removeOldHistoricalReceiverData(withNew, clientConfig.keyRetentionConfig.retainKeysForEpochs)
        : [withNew, []];
    return result;
}
function removeOldHistoricalReceiverData(historicalReceiverData, max) {
    const sortedEpochs = [...historicalReceiverData.keys()].sort((a, b) => (a < b ? -1 : 1));
    const cutoff = sortedEpochs.length - max;
    const toBeDeleted = [];
    for (let n = 0; n < cutoff; n++) {
        appendSecretTreeValues(historicalReceiverData.get(sortedEpochs[n]).secretTree, toBeDeleted);
    }
    if (max === 0) {
        return [new Map(), toBeDeleted];
    }
    else {
        const map = new Map(sortedEpochs.slice(-max).map((epoch) => [epoch, historicalReceiverData.get(epoch)]));
        return [map, toBeDeleted];
    }
}
