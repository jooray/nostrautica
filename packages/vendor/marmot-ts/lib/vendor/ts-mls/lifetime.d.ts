import { Encoder } from "./codec/tlsEncoder.js";
import { Decoder } from "./codec/tlsDecoder.js";
import { LifetimeConfig } from "./lifetimeConfig.js";
import { ValidationError } from "./mlsError.js";
/** @public */
export interface Lifetime {
    notBefore: bigint;
    notAfter: bigint;
}
export declare const lifetimeEncoder: Encoder<Lifetime>;
export declare const lifetimeDecoder: Decoder<Lifetime>;
/** @public */
export declare function defaultLifetime(): Lifetime;
export declare function validateLifetime(lifetime: Lifetime, config: LifetimeConfig, sentByClient: boolean): ValidationError | undefined;
