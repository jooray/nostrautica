/** @module @category Core - Extensions */
/** Replaces an extension in an array of extensions */
export function replaceExtension(extensions, extension) {
    return extensions.map((ext) => ext.extensionType === extension.extensionType ? extension : ext);
}
