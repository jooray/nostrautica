/**
 * What the schemas accept must not move when zod does. Every case here is one
 * where stock zod 4 answers differently from the zod 3 that installed web clients
 * run, or from the Android app's Kotlin copy of these rules (Schemas.kt).
 */
import { describe, expect, it } from "vitest";
import { ZodError } from "zod";
import {
  attendeeProfileSchema,
  coordinatorAnnounceSchema,
  matchListContentSchema,
  parsePayloadSafe,
  perEventSettingsSchema,
  profileSubmissionContentSchema,
  userSettingsSchema,
  MAX_ABOUT,
} from "./schemas.js";
import { int, text, z } from "./zod.js";

const HEX = "ab".repeat(32);
const EMOJI = "\u{1F600}"; // one code point, two UTF-16 units

describe("string caps count UTF-16 units, as String.length and Kotlin do", () => {
  it("text() measures units at the boundary", () => {
    expect(text(4).safeParse(EMOJI.repeat(2)).success).toBe(true);
    expect(text(4).safeParse(EMOJI.repeat(2) + "x").success).toBe(false);
    // The trap itself: stock zod 4 lets four emoji (8 units) through a cap of 4.
    expect(z.string().max(4).safeParse(EMOJI.repeat(4)).success).toBe(true);
    expect(text(4).safeParse(EMOJI.repeat(4)).success).toBe(false);
  });

  it("a bio older readers would reject is rejected here too", () => {
    expect(attendeeProfileSchema.safeParse({ about: EMOJI.repeat(MAX_ABOUT / 2) }).success).toBe(true);
    const over = attendeeProfileSchema.safeParse({ about: EMOJI.repeat(MAX_ABOUT / 2 + 1) });
    expect(over.success).toBe(false);
    expect(over.error?.issues[0]).toMatchObject({ code: "too_big", path: ["about"], maximum: MAX_ABOUT });
  });
});

describe("int() is Number.isInteger, not the safe range", () => {
  it.each([0, -1, 2 ** 53, 2 ** 60])("accepts %d", (n) => {
    expect(int().parse(n)).toBe(n);
  });
  it.each([1.5, NaN, Infinity, "1", null])("rejects %s", (n) => {
    expect(int().safeParse(n).success).toBe(false);
  });
  it("still chains with bounds", () => {
    expect(int().positive().safeParse(0).success).toBe(false);
    expect(int().min(0).max(3).safeParse(4).success).toBe(false);
  });
});

describe("URLs", () => {
  it("come back exactly as they were signed, whitespace included", () => {
    for (const url of ["https://a.example/x", " https://a.example/x", "https://a.example/x\n", "HTTPS://A.example"]) {
      expect(attendeeProfileSchema.parse({ links: [url] }).links).toEqual([url]);
    }
  });
  it("must parse and be https", () => {
    for (const url of ["", "x", "https://", "http://a.example", "javascript:alert(1)"]) {
      expect(attendeeProfileSchema.safeParse({ links: [url] }).success, url).toBe(false);
    }
  });
});

describe("defaults", () => {
  it("an announcement without `features` gets every inner default", () => {
    // zod 4's `.default({})` would return `{}`, with `matching` undefined.
    const parsed = coordinatorAnnounceSchema.parse({ v: 2, name: "x" });
    expect(parsed.features).toEqual({ matching: true, talks: false, chat: [] });
  });

  it("optional fields that are absent stay absent", () => {
    const settings = perEventSettingsSchema.parse({ v: 2 });
    expect(settings).toEqual({ v: 2, favorites: [], want_to_meet: [], met: [], notes: {} });
    expect("clock" in settings).toBe(false);
  });

  it("are fresh objects: editing one result cannot leak into the next", () => {
    const first = perEventSettingsSchema.parse({ v: 2 });
    first.favorites.push(HEX);
    first.notes[HEX] = "leak";
    coordinatorAnnounceSchema.parse({ v: 2, name: "x" }).features.chat.push("leak");
    expect(perEventSettingsSchema.parse({ v: 2 })).toEqual({ v: 2, favorites: [], want_to_meet: [], met: [], notes: {} });
    expect(coordinatorAnnounceSchema.parse({ v: 2, name: "x" }).features.chat).toEqual([]);
  });

  it("user settings stored with only a version still load", () => {
    expect(userSettingsSchema.parse({ v: 2 })).toMatchObject({ theme: "system", language: "en", relays: [] });
  });
});

describe("shape", () => {
  it("unknown keys from a newer client are dropped, not fatal", () => {
    const parsed = matchListContentSchema.parse({ v: 2, computed_at: 1, matches: [], from_the_future: 1 });
    expect(parsed).toEqual({ v: 2, computed_at: 1, matches: [] });
  });

  it("a failure is a ZodError and an Error, with a path and a message to show", () => {
    // coordinator.ts branches on `instanceof ZodError`; the app shows issues[0].
    const res = parsePayloadSafe(profileSubmissionContentSchema, { v: 2, rev: 0, profile: { links: ["nope"] } });
    if (res.ok || res.reason !== "invalid") throw new Error("expected an invalid payload");
    expect(res.error).toBeInstanceOf(ZodError);
    expect(res.error).toBeInstanceOf(Error);
    expect(res.error.issues[0]).toMatchObject({ path: ["profile", "links", 0], message: "must be an https URL" });
  });

  it("never builds code from strings: the app's CSP forbids it", () => {
    expect(z.config().jitless).toBe(true);
  });
});
