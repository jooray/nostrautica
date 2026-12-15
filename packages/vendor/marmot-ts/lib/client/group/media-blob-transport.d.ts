import type { EventSigner } from "applesauce-core";
import type { MediaBlobTransport } from "./media-transfer.js";
export interface BlossomMediaTransportOptions {
    signer: EventSigner;
    /**
     * Contact-time permission, checked before signing or fetching. Defaults to
     * HTTPS, rejecting non-routable literal hosts and localhost. A callback can allow local
     * development endpoints. DNS resolution is controlled by the fetch/network
     * implementation; use a resolver-aware fetch or egress policy to restrict it.
     */
    allowDestination?: (url: URL) => boolean;
    fetch?: typeof globalThis.fetch;
    /**
     * A download that yields no response headers or body bytes for this long is
     * abandoned so the next locator can be tried. Default 30 seconds (MDK's
     * body-idle timeout). The per-transfer deadline still bounds the whole
     * download.
     */
    stallTimeoutMs?: number;
}
/**
 * Encoding of the kind-24242 event in a Blossom `Authorization: Nostr` header.
 * `base64url` (unpadded) is what BUD-11 specifies; `base64` (standard alphabet,
 * padded) is what most deployed servers decode, and the reference server
 * accepts both.
 */
export type BlossomAuthEncoding = "base64" | "base64url";
/** Encode a signed kind-24242 event as a Blossom `Authorization` header value. */
export declare function encodeBlossomAuthorization(event: unknown, encoding: BlossomAuthEncoding): string;
/** Non-success HTTP response from a media server. */
export declare class MediaHttpError extends Error {
    /** HTTP status code. */
    readonly status: number;
    /**
     * Server-supplied reason (`X-Reason` header or response text), with control
     * characters removed, long tokens redacted and capped at 200 characters.
     */
    readonly reason?: string | undefined;
    /** Host name of the server that answered. */
    readonly host?: string | undefined;
    constructor(
    /** HTTP status code. */
    status: number, 
    /**
     * Server-supplied reason (`X-Reason` header or response text), with control
     * characters removed, long tokens redacted and capped at 200 characters.
     */
    reason?: string | undefined, 
    /** Host name of the server that answered. */
    host?: string | undefined);
}
/** Bounded BUD-01/02 adapter. Redirects, browser credentials and caching are disabled. */
export declare function createBlossomMediaTransport(options: BlossomMediaTransportOptions): MediaBlobTransport;
