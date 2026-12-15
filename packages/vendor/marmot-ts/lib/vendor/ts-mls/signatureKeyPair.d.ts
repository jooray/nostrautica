import { CiphersuiteImpl } from "./crypto/ciphersuite.js";
/** @public */
export interface SignatureKeyPair {
    signKey: Uint8Array;
    publicKey: Uint8Array;
}
/** @public */
export declare function generateSignatureKeyPair(cipherSuite: CiphersuiteImpl): Promise<SignatureKeyPair>;
