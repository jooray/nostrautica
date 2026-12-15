/** @public */
export const unsafeTestingAuthenticationService = {
    async validateCredentialBatch(_batches) {
        return { kind: "ok" };
    },
    batchSize: 32,
};
