/** @module @category Client - Marmot Client */
import { bytesToHex } from "@noble/hashes/utils.js";
import { watchCurrent } from "../utils/watch-current.js";
import { isRumor } from "applesauce-common/helpers/gift-wrap";
import { defaultCryptoProvider, } from "../vendor/ts-mls/index.js";
import { getMarmotGroupView } from "../core/client-state.js";
import { defaultCapabilities } from "../core/default-capabilities.js";
import { getWelcome, getWelcomeGroupRelays, getWelcomeKeyPackageEventId, getWelcomeKeyPackageRefs, readWelcomeGroupInfo, } from "../core/welcome.js";
import { logger } from "../utils/debug.js";
import { GroupsManager } from "./groups-manager.js";
import { MediaManager } from "./media-manager.js";
import { createBlossomMediaTransport } from "./group/media-blob-transport.js";
import { InviteManager } from "./invite-manager.js";
import { KeyPackageManager, } from "./key-package-manager.js";
import { defaultVerifyEvent } from "./verify.js";
const log = logger.extend("client");
export class MarmotClient {
    /** The signer used for the clients identity */
    signer;
    /**
     * The capabilities passed in the options, or else {@link defaultCapabilities},
     * which lists the ciphersuites of the default crypto provider. Without
     * explicit capabilities, generated KeyPackages advertise exactly the
     * ciphersuites the configured `cryptoProvider` supports.
     */
    capabilities;
    /** The nostr relay pool to use for the client */
    network;
    /** Manages key package lifecycle: local storage, publishing, and rotation */
    keyPackages;
    /** Manages group lifecycle: persistence, caching, creation, loading, leaving */
    groups;
    /** Manages invite lifecycle: ingestion, decryption, and storage */
    invites;
    /** Sends, lists and downloads encrypted media attachments in groups. */
    media;
    /** The client's account and per-group databases. */
    database;
    /** Crypto provider for cryptographic operations */
    cryptoProvider;
    constructor(options) {
        this.signer = options.signer;
        this.capabilities = options.capabilities ?? defaultCapabilities();
        this.network = options.network;
        this.cryptoProvider = options.cryptoProvider ?? defaultCryptoProvider;
        const verifyEvent = options.verifyEvent ?? defaultVerifyEvent;
        this.database = options.database;
        this.keyPackages = new KeyPackageManager({
            database: options.database.account,
            signer: options.signer,
            network: options.network,
            clientId: options.clientId,
            cryptoProvider: this.cryptoProvider,
            capabilities: options.capabilities,
            getSignatureKeyPair: options.getSignatureKeyPair,
            verifyEvent,
            hasAdoptedGroup: async (groupId, adoptionTag) => {
                if (adoptionTag === undefined)
                    return this.groups.has(groupId);
                const database = await this.database.groups.open(bytesToHex(groupId));
                try {
                    const record = await database.group();
                    return ((record.state !== undefined ||
                        record.disbandTombstone !== undefined) &&
                        record.adoptionIds?.includes(adoptionTag) === true);
                }
                finally {
                    await database.close();
                }
            },
        });
        this.groups = new GroupsManager({
            database: options.database,
            convergencePolicy: options.convergencePolicy,
            ingestionPool: options.ingestionPool,
            signer: this.signer,
            network: this.network,
            audit: options.audit,
            auditContext: options.auditContext,
            cryptoProvider: this.cryptoProvider,
            verifyEvent,
            mediaCache: options.mediaCache,
        });
        this.media = new MediaManager({
            groups: this.groups,
            transport: options.mediaTransport ??
                createBlossomMediaTransport({ signer: this.signer }),
        });
        this.invites = new InviteManager({
            signer: this.signer,
            database: options.database.account,
            network: this.network,
            verifyEvent,
        });
    }
    /**
     * Releases loaded groups and their connections and revokes media object
     * URLs, without deleting persisted state. Safe to call repeatedly. The
     * injected database, network and media cache remain owned by the caller
     * and are not closed.
     *
     * Do not reuse this client after disposal. Caller-owned invite listeners and
     * watchers should still be stopped with their handles or AbortSignals.
     */
    dispose() {
        this.media.dispose();
        this.groups.dispose();
    }
    // ---------------------------------------------------------------------------
    // Welcome / invite flows
    //
    // These are higher-level methods that combine key package lookup with
    // MLS join logic. They delegate group persistence/caching to `this.groups`.
    // ---------------------------------------------------------------------------
    /**
     * Reads the {@link GroupInfo} from a Welcome rumor without joining the group.
     *
     * Finds the local key package that matches one of the welcome's recipient slots,
     * then decrypts the group info using that key package. Useful for previewing
     * group metadata (name, relays, admins) before deciding to join.
     *
     * @param welcomeRumor - The decrypted kind 444 welcome rumor
     * @returns The decrypted GroupInfo, or null if no matching key package is found or decryption fails
     */
    async readInviteGroupInfo(welcomeRumor) {
        const welcome = isRumor(welcomeRumor)
            ? getWelcome(welcomeRumor)
            : welcomeRumor;
        // Reuse the same candidate selection as joinGroupFromWelcome (ref matches
        // first), then try decrypting the group info with each until one succeeds.
        const candidates = await this.keyPackages.selectForWelcome(welcome);
        for (const candidate of candidates) {
            try {
                const ciphersuiteImpl = await this.cryptoProvider.getCiphersuiteImpl(candidate.publicPackage.cipherSuite);
                return await readWelcomeGroupInfo({
                    welcome,
                    keyPackage: candidate,
                    ciphersuiteImpl,
                });
            }
            catch {
                // Ignore error, try other key packages
            }
        }
        return null;
    }
    /**
     * Whether we still hold the private KeyPackage a Welcome is addressed to —
     * i.e. whether {@link joinGroupFromWelcome} can succeed for this invite.
     * Accepting an invite whose KeyPackage we no longer hold (e.g. it rotated
     * away) would fail with "No matching KeyPackage found". Never throws: an
     * unparseable Welcome yields `false`.
     */
    async canJoinInvite(invite) {
        try {
            for (const ref of getWelcomeKeyPackageRefs(invite)) {
                if (await this.keyPackages.has(ref))
                    return true;
            }
            return false;
        }
        catch {
            return false;
        }
    }
    /**
     * Decodes everything showable about an invite *before* committing to join.
     * Rumor-level fields (relays, KeyPackage event id, cipher suite, recipient
     * count) decode without key material; the `group` block requires decrypting
     * the Welcome with a held KeyPackage via {@link readInviteGroupInfo} and is
     * null when we don't hold it. Never throws — a malformed Welcome or failed
     * preview just yields the fields it could read.
     */
    async previewWelcome(invite) {
        const preview = {
            relays: getWelcomeGroupRelays(invite),
            keyPackageEventId: getWelcomeKeyPackageEventId(invite),
            group: null,
        };
        try {
            const welcome = getWelcome(invite);
            preview.cipherSuite = welcome.cipherSuite;
            preview.recipientCount = welcome.secrets.length;
        }
        catch {
            // Unparseable Welcome — leave the MLS-struct fields undefined.
        }
        try {
            const groupInfo = await this.readInviteGroupInfo(invite);
            if (groupInfo) {
                preview.groupId = bytesToHex(groupInfo.groupContext.groupId);
                preview.epoch = groupInfo.groupContext.epoch;
                const view = getMarmotGroupView(groupInfo);
                if (view) {
                    preview.group = {
                        name: view.name,
                        description: view.description,
                        adminPubkeys: view.adminPubkeys,
                        relays: view.relays,
                    };
                }
            }
        }
        catch {
            // Best-effort preview; keep the rumor-level fields already decoded.
        }
        return preview;
    }
    /**
     * Like {@link InviteManager.watchUnread}, but annotates each invite with
     * whether it's {@link canJoinInvite | joinable}. Lets an app default to showing
     * only acceptable invites while still being able to reveal the rest.
     *
     * Pass an AbortSignal to stop watching. Abort, return, throw, and async
     * disposal release listeners and interrupt pending reads without another event.
     * Abandoned reads may finish internally; their results are ignored.
     */
    watchInvites(options = {}) {
        return watchCurrent({
            ...options,
            read: async () => {
                const invites = await this.invites.getUnread();
                const joinable = await Promise.all(invites.map((invite) => this.canJoinInvite(invite)));
                return invites.map((invite, index) => ({
                    invite,
                    joinable: joinable[index],
                }));
            },
            subscribe: (changed) => {
                const offInvites = this.invites.onUnreadChanged(changed);
                // Joinability depends on which KeyPackages are held locally.
                this.keyPackages.on("added", changed);
                this.keyPackages.on("removed", changed);
                this.keyPackages.on("updated", changed);
                return () => {
                    offInvites();
                    this.keyPackages.off("added", changed);
                    this.keyPackages.off("removed", changed);
                    this.keyPackages.off("updated", changed);
                };
            },
        });
    }
    /**
     * Joins a group from a Welcome message received via NIP-59 gift wrap.
     *
     * This method:
     * 1. Decodes the Welcome message from the kind 444 event
     * 2. Finds the matching local KeyPackage private material from the store
     * 3. Calls ts-mls joinGroup() to create a new ClientState
     * 4. Persists the resulting ClientState via `this.groups.adoptClientState()`
     * 5. Finalizes a durable consumption receipt: retires single-use private
     *    material and retains reusable packages marked as used
     * 6. Publishes a fresh KeyPackage into the consumed package's slot
     *    ({@link KeyPackageManager.replaceConsumed}); a failed publish is logged
     *    and leaves `replacementKeyPackage` undefined
     * 7. Returns a MarmotGroup instance
     *
     * When `replacementKeyPackage` is undefined, call
     * `client.keyPackages.ensurePublished()` so the account stays invitable.
     *
     * @returns The joined group, the consumed KeyPackageRef, and the slot's
     *   replacement KeyPackage
     * @throws Error if no matching KeyPackage is found or if joining fails
     */
    async joinGroupFromWelcome(options) {
        const { welcomeRumor } = options;
        log("joining group from welcome rumor %s", welcomeRumor.id);
        const welcome = getWelcome(welcomeRumor);
        // ts-mls v2: welcome.cipherSuite is a numeric CiphersuiteId
        const ciphersuiteImpl = await this.cryptoProvider.getCiphersuiteImpl(welcome.cipherSuite);
        // Candidate selection (KeyPackageRef matching) lives in the key-package
        // layer; the MLS join + leaf-proof validation + persistence live in the
        // group layer — mirroring darkmatter's engine `do_join_welcome` rather than
        // doing protocol matching here in the composition root.
        await this.keyPackages.finalizeConsumptions();
        const candidates = await this.keyPackages.selectForWelcome(welcome);
        const { group, consumedKeyPackageRef } = await this.groups.joinFromWelcome({
            welcome,
            candidates,
            ciphersuiteImpl,
            beforeAdopt: (groupId, ref, adoptionTag) => this.keyPackages.recordConsumption(groupId, ref, adoptionTag),
        });
        // Receipt retirement follows durable group adoption. A crash between stores
        // delays cleanup until manager startup/retry; it never consumes rejected keys.
        let replacementKeyPackage;
        if (consumedKeyPackageRef) {
            await this.keyPackages.finalizeConsumptions();
            // foundation/key-packages.md "Refreshing a slot": a consumed KeyPackage
            // stays selectable on relays until a new one replaces it in its slot.
            replacementKeyPackage = await this.keyPackages
                .replaceConsumed(consumedKeyPackageRef)
                .catch((error) => {
                log("failed to replace consumed key package: %O", error);
                return undefined;
            });
        }
        log("joined group %s", group.idStr);
        // refs/marmot/protocol-core/joining.md: callers are responsible for calling
        // group.selfUpdate() after joining to rotate leaf key material for forward
        // secrecy. Doing it automatically here caused the joining member to fork off
        // to a new epoch before other members could ingest the commit.
        return { group, consumedKeyPackageRef, replacementKeyPackage };
    }
}
