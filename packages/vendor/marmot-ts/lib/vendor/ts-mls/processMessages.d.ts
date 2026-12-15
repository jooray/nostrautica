import { ClientState } from "./clientState.js";
import { IncomingMessageAction, IncomingMessageCallback } from "./incomingMessageAction.js";
import { MlsFramedMessage } from "./message.js";
import { PrivateMessage } from "./privateMessage.js";
import { PublicMessage } from "./publicMessage.js";
import { Sender } from "./sender.js";
import type { MlsContext } from "./mlsContext.js";
import { KeyPackage } from "./keyPackage.js";
import { ProposalAdd } from "./proposal.js";
/** @public */
export type ProcessMessageResult = {
    kind: "newState";
    newState: ClientState;
    actionTaken: IncomingMessageAction;
    consumed: Uint8Array[];
    aad: Uint8Array;
    senderLeafIndex: number | undefined;
} | {
    kind: "applicationMessage";
    message: Uint8Array;
    newState: ClientState;
    consumed: Uint8Array[];
    aad: Uint8Array;
    senderLeafIndex: number;
};
/**
 * Process private message and apply proposal or commit and return the updated ClientState or return an application message
 *
 * @public
 */
export declare function processPrivateMessage(params: {
    context: MlsContext;
    state: ClientState;
    privateMessage: PrivateMessage;
    callback?: IncomingMessageCallback;
}): Promise<ProcessMessageResult>;
/** @public */
export interface NewStateWithActionTaken {
    newState: ClientState;
    actionTaken: IncomingMessageAction;
    consumed: Uint8Array[];
    aad: Uint8Array;
    sender: Sender;
}
/** @public */
export declare function processPublicMessage(params: {
    context: MlsContext;
    state: ClientState;
    publicMessage: PublicMessage;
    callback?: IncomingMessageCallback;
}): Promise<NewStateWithActionTaken>;
/** @public */
export declare function processMessage(params: {
    context: MlsContext;
    state: ClientState;
    message: MlsFramedMessage;
    callback?: IncomingMessageCallback;
}): Promise<ProcessMessageResult>;
/** @public */
export declare function processKeyPackage(params: {
    context: MlsContext;
    state: ClientState;
    keyPackage: KeyPackage;
}): Promise<ProposalAdd>;
