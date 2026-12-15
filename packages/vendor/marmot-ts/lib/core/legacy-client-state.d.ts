/** AEAD nonce length shared by every ts-mls ciphersuite. */
export declare const LEGACY_NONCE_LENGTH = 12;
/** The KDF hash output length and AEAD key length for a ciphersuite, or undefined. */
export declare function legacySuiteParams(cipherSuite: number): {
    hashLength: number;
    keyLength: number;
} | undefined;
/**
 * Converts rc.14 ClientState bytes to the ts-mls 2.0.0 layout. Returns
 * undefined when the bytes do not parse as the rc.14 layout or use an
 * unknown ciphersuite.
 */
export declare function convertLegacyClientState(bytes: Uint8Array): Uint8Array | undefined;
