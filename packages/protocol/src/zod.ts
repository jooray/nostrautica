/**
 * The one place the protocol gets zod from, plus the checks whose meaning on the
 * wire must not follow a zod upgrade.
 *
 * zod 4 redefined three checks these schemas rely on, and every one would have
 * changed what this client accepts from, or publishes to, builds that are already
 * installed (the web app before 0.20.0, and the Android app, whose Schemas.kt
 * mirrors these rules in Kotlin):
 *
 *  - `.max()` on a string counts Unicode code points, not UTF-16 units. A bio of
 *    1,500 emoji would pass here and fail in every older reader, which drops the
 *    whole directory entry. See {@link text}.
 *  - `.int()` rejects integers above 2^53. See {@link int}.
 *  - `.url()` trims its input and strips tabs and newlines, so the parsed value is
 *    no longer the string that was signed. `httpsUrl` in schemas.ts does without it.
 *
 * `zod-compat.test.ts` pins all of this.
 */
import { z } from "zod";

// zod 4 compiles object parsers with `new Function`. The app's CSP has no
// 'unsafe-eval', so its feature probe would fail and log a CSP violation on every
// page load before falling back to exactly this mode. It must run before any
// z.object() call, which is why schemas import `z` from here and not from "zod".
z.config({ jitless: true });

export { z };

/** A string of at most `max` UTF-16 units: `String.length`, the same count as Kotlin's. */
export function text(max: number) {
  return z.string().check((ctx) => {
    if (ctx.value.length <= max) return;
    ctx.issues.push({
      code: "too_big",
      origin: "string",
      maximum: max,
      inclusive: true,
      input: ctx.value,
      message: `String must contain at most ${max} character(s)`,
      continue: true,
    });
  });
}

/** An integer of any magnitude (`Number.isInteger`), not only the safe range. */
export function int() {
  return z.number().check((ctx) => {
    if (Number.isInteger(ctx.value)) return;
    ctx.issues.push({
      code: "invalid_type",
      expected: "int",
      input: ctx.value,
      message: "Expected integer, received float",
      continue: true,
    });
  });
}
