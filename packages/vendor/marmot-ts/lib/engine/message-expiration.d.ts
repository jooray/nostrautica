import type { ClientState } from "../vendor/ts-mls/index.js";
/** The authenticated source context can outlive its full fork snapshot. */
export declare function messageExpiration(payload: Uint8Array, state: ClientState, sourceEpoch: bigint | undefined): bigint | undefined;
export declare function expirationIsDue(expiresAt: bigint | undefined): boolean;
