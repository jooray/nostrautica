import type { MediaAttachment } from "./types.js";
/**
 * A local file name for an attachment whose `filename` was chosen by a peer.
 *
 * Keeps only the last path component (`/` and `\` both separate) and removes
 * control and format characters (including bidi overrides and zero-width
 * joiners), leading dots (a peer must not plant `.npmrc` or `.envrc`),
 * trailing dots and spaces; it replaces the characters Windows forbids
 * (`<>:"|?*`) with `_` and prefixes Windows device names with `_`. The result fits in
 * `maxBytes` UTF-8 bytes (default 255), keeping a short extension when the
 * name is shortened. When nothing usable is left, it falls back to the first
 * 16 hex digits of the ciphertext hash with an extension from the media type
 * (`3f2a….png`, else `.bin`).
 *
 * The media cache never uses filenames; this is for apps that save a file.
 * Open the result with an exclusive flag (`wx`) so it never replaces a file.
 */
export declare function safeMediaFilename(attachment: Pick<MediaAttachment, "filename"> & Partial<Pick<MediaAttachment, "mediaType" | "ciphertextSha256">>, options?: {
    maxBytes?: number;
}): string;
