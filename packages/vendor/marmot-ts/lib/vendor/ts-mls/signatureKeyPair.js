/** @public */
export function generateSignatureKeyPair(cipherSuite) {
    return cipherSuite.signature.keygen();
}
