/** Encodes binary Nostr event content as base64. */
export declare function encodeBase64Content(bytes: Uint8Array): string;
/** Decodes base64 Nostr event content. */
export declare function decodeBase64Content(content: string): Uint8Array;
