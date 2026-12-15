/** @module @category Client - Group */
import type { Rumor } from "applesauce-common/helpers/gift-wrap";
import type { GroupSessionSendIntent } from "../session/group-effects.js";
/** Options for {@link createChatRumor}. */
export type CreateChatRumorOptions = {
    /** The author's Nostr public key (hex). */
    pubkey: string;
    /** The text content of the chat message. */
    content: string;
    /**
     * Optional Nostr tags to include on the rumor. They come first, in this
     * order; the `p` tags for mentions in the content are appended.
     */
    tags?: string[][];
    /** Override the rumor `created_at`; defaults to the current unix time. */
    created_at?: number;
};
/**
 * Builds an unsigned kind 9 chat rumor with its `id` filled in.
 *
 * This is app-level convenience: kind 9 is a chat convention, not part of the
 * Marmot protocol. Pair it with {@link createApplicationMessageIntent} and
 * drive the result through {@link GroupSession.send} /
 * {@link GroupsManager.send}.
 *
 * Profile links in the content are tagged as mentions, the way NIP-27 readers
 * expect: each `nostr:npub…` or `nostr:nprofile…` link adds one `p` tag for
 * that pubkey, once per pubkey, after the tags passed in
 * {@link CreateChatRumorOptions.tags}. A `nprofile` link keeps its first relay
 * as the tag's relay hint. The content is sent as written.
 */
export declare function createChatRumor(options: CreateChatRumorOptions): Rumor;
/**
 * Serializes an unsigned application rumor into an `applicationMessage` session
 * intent ready for {@link GroupSession.send} or {@link GroupsManager.send}.
 *
 * The rumor must be unsigned and is serialized per the Marmot spec before being
 * encrypted via MLS.
 */
export declare function createApplicationMessageIntent(rumor: Rumor, options?: {
    expectedParent?: string;
}): Extract<GroupSessionSendIntent, {
    kind: "applicationMessage";
}>;
