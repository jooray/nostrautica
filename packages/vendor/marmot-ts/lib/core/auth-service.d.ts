import { AuthenticationService } from "../vendor/ts-mls/index.js";
/**
 * Marmot credential policy (`foundation/identity.md`): a `basic`
 * credential whose identity is a valid 32-byte x-only secp256k1 public key.
 * Rejecting non-curve identities here is the inbound gate that stops a peer
 * adding a member whose account identity is not a real Nostr pubkey.
 *
 * Identity continuity across leaf replacements (`oldCredential`) is enforced
 * by the integrity layer, which reports it as a terminal violation instead of
 * rejecting the commit here.
 */
export declare const marmotAuthService: AuthenticationService;
