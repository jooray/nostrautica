import { CiphersuiteImpl } from "./crypto/ciphersuite.js";
import { PskId } from "./presharedkey.js";
export interface PskIndex {
    findPsk(preSharedKeyId: PskId): Uint8Array | undefined;
}
export declare function validatePskId(id: PskId, nonceLength: number, isResumption?: boolean): void;
export declare function accumulatePskSecret(groupedPsk: PskId[], pskSearch: PskIndex, cs: CiphersuiteImpl, zeroes: Uint8Array, isResumption?: boolean): Promise<Uint8Array>;
