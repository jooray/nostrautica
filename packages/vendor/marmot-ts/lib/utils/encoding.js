/** @module @category Utilities */
import { base64 } from "@scure/base";
/** Encodes binary Nostr event content as base64. */
export function encodeBase64Content(bytes) {
    return base64.encode(bytes);
}
/** Decodes base64 Nostr event content. */
export function decodeBase64Content(content) {
    try {
        return base64.decode(content);
    }
    catch (error) {
        throw new Error(`Failed to decode base64 content: ${error instanceof Error ? error.message : String(error)}`);
    }
}
