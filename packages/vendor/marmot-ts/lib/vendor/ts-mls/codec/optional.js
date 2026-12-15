import { uint8Decoder } from "./number.js";
export function optionalEncoder(encodeT) {
    return (t) => {
        if (t !== undefined) {
            const [len, write] = encodeT(t);
            return [
                len + 1,
                (offset, buffer) => {
                    const view = new DataView(buffer);
                    view.setUint8(offset, 0x1);
                    write(offset + 1, buffer);
                },
            ];
        }
        else {
            return [
                1,
                (offset, buffer) => {
                    const view = new DataView(buffer);
                    view.setUint8(offset, 0x0);
                },
            ];
        }
    };
}
export function optionalDecoder(decodeT) {
    return (b, offset) => {
        const presenceOctet = uint8Decoder(b, offset)?.[0];
        if (presenceOctet === 0)
            return [undefined, 1];
        if (presenceOctet !== 1)
            return undefined;
        const result = decodeT(b, offset + 1);
        return result === undefined ? undefined : [result[0], result[1] + 1];
    };
}
