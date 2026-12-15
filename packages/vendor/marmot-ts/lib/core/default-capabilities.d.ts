/** @module @category Core - Capabilities */
import { Capabilities, CiphersuiteId, CryptoProvider } from "../vendor/ts-mls/index.js";
/** Options for {@link defaultCapabilities}. */
export type DefaultCapabilitiesOptions = {
    /**
     * MLS ciphersuites the client can operate in. Defaults to every ciphersuite
     * ts-mls implements, which is what the default crypto provider supports:
     * marmot-ts installs all of its optional crypto dependencies. Use
     * {@link getSupportedCiphersuites} to derive this list from a custom provider.
     * Ciphersuites without Marmot account identity proof support are dropped,
     * and GREASE values are always added.
     */
    ciphersuites?: readonly CiphersuiteId[];
};
/**
 * Default capabilities for Marmot key packages.
 *
 * Per `protocol-core/group-setup.md` (capability checks before create/add) and
 * `foundation/key-packages.md`, KeyPackages MUST advertise the capabilities a Marmot group
 * requires — the extensions and proposals `ensureMarmotCapabilities` adds (app_data_dictionary,
 * the agent-text-stream `receive` role, app_data_update, self_remove) — to pass
 * validation when added to groups.
 *
 * KeyPackages advertise what the client can support (`foundation/key-packages.md`
 * "Capability advertising"), so the ciphersuite list is the set the client can
 * actually operate in rather than only the ciphersuite of one KeyPackage. Prefer
 * {@link getSupportedCapabilities} when a crypto provider is at hand.
 */
export declare function defaultCapabilities(options?: DefaultCapabilitiesOptions): Capabilities;
/**
 * The MLS ciphersuites a Marmot client using `provider` can run groups in, in
 * ts-mls registry order: `getCiphersuiteImpl` resolves (for the default
 * provider, its optional crypto dependencies load) and Marmot's account
 * identity proof supports the ciphersuite's signature scheme. The result is
 * cached per provider.
 */
export declare function getSupportedCiphersuites(provider?: CryptoProvider): Promise<CiphersuiteId[]>;
/**
 * {@link defaultCapabilities} advertising exactly the ciphersuites `provider`
 * supports ({@link getSupportedCiphersuites}).
 */
export declare function getSupportedCapabilities(provider?: CryptoProvider): Promise<Capabilities>;
