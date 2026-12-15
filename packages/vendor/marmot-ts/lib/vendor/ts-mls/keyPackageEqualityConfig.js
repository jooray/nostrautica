import { credentialEquals } from "./credential.js";
import { constantTimeEqual } from "./util/constantTimeCompare.js";
/** @public */
export const defaultKeyPackageEqualityConfig = {
    compareKeyPackages(a, b) {
        return constantTimeEqual(a.leafNode.signaturePublicKey, b.leafNode.signaturePublicKey);
    },
    compareKeyPackageToLeafNode(a, b) {
        if (constantTimeEqual(a.leafNode.signaturePublicKey, b.signaturePublicKey))
            return true;
        return credentialEquals(a.leafNode.credential, b.credential);
    },
};
