/** @module @category Client - Media Cache */
/** A browser object URL for cached media. Release it when the view goes away. */
export interface MediaObjectUrl {
    readonly url: string;
    /**
     * Gives up this handle. The URL is revoked once every handle for the same
     * body is released, or when the body is deleted. Idempotent.
     */
    release(): void;
    [Symbol.dispose](): void;
}
/** Whether this runtime can create object URLs (`URL.createObjectURL`). */
export declare function objectUrlsSupported(): boolean;
/**
 * One object URL per cached body, shared through a reference count. Each
 * acquire returns its own handle; the URL is revoked when the last handle is
 * released, when the body is deleted, or on dispose. Handles that are garbage
 * collected without release are released by a `FinalizationRegistry` where
 * the runtime has one.
 *
 * @internal
 */
export declare class ObjectUrls {
    #private;
    /** Number of live URLs, for tests and diagnostics. */
    get size(): number;
    /** Whether a URL is live for the body. */
    has(groupId: string, hash: string): boolean;
    /**
     * A handle for the body's URL, creating it from `blob()` (and pinning the
     * body with `pin`) when none is live.
     */
    acquire(groupId: string, hash: string, blob: () => Promise<Blob | undefined>, pin?: () => () => void): Promise<MediaObjectUrl | undefined>;
    /** Revokes the body's URL; its handles become no-ops. */
    revoke(groupId: string, hash: string): void;
    /** Revokes every URL of one group, or of all groups. */
    revokeAll(groupId?: string): void;
    /** Revokes every URL and refuses new ones. */
    dispose(): void;
}
