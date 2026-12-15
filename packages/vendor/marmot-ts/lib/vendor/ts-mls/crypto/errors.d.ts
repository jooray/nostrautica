import { CiphersuiteImpl } from "./ciphersuite.js";
export declare function runCryptoOperation<T>(operation: string, run: () => Promise<T>): Promise<T>;
export declare function wrapCiphersuiteErrors(impl: CiphersuiteImpl): CiphersuiteImpl;
