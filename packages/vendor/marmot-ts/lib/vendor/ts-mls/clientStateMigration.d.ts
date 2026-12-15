import { ClientState } from "./clientState.js";
import { CiphersuiteImpl } from "./crypto/ciphersuite.js";
/** @public */
export interface DecodeClientStateV1Params {
    /** Bytes produced by ts-mls 1.x's encodeGroupState (including the ratchet tree). */
    encodedState: Uint8Array;
    /** Must use the same ciphersuite ID and algorithms as the saved group. */
    cipherSuite: CiphersuiteImpl;
    /** Defaults to 64,000,000 bytes. */
    maxInputSize?: number;
}
/**
 * Decode a ts-mls 1.x binary GroupState into a 2.x ClientState, preserving
 * current and historical ratchet generations and retained message keys.
 *
 * This is asynchronous because retained generation secrets must be converted
 * to keys and nonces. Throws CodecError for malformed or trailing data, or
 * UsageError if the supplied ciphersuite does not match the saved group.
 * Supports the binary format introduced in 1.5. Legacy non-RFC encodings
 * that would change authenticated data (such as external_senders) are rejected.
 * As with clientStateDecoder, decoded secret buffers may reference the input.
 *
 * @public
 */
export declare function decodeClientStateV1(params: DecodeClientStateV1Params): Promise<ClientState>;
