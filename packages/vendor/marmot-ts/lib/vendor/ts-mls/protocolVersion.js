import { uint16Decoder, uint16Encoder } from "./codec/number.js";
import { mapDecoderOption } from "./codec/tlsDecoder.js";
/** @public */
export const protocolVersions = {
    mls10: 1,
};
export const protocolVersionEncoder = uint16Encoder;
export const protocolVersionDecoder = mapDecoderOption(uint16Decoder, (v) => v);
