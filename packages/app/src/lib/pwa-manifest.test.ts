/**
 * PWA installability artifact test (audit U6). The manifest is generated but was
 * never linked from the built HTML, so Chromium never treated the app as
 * installable (`beforeinstallprompt` never fired). This asserts the manifest
 * link exists and is consistent with the manifest, the SW registration, and the
 * icons — both in the SOURCE templates (always) and, when a build is present, in
 * the actual `build/` artifact (the BASE_PATH=/app production output).
 */
import { describe, it, expect } from "vitest";
import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { resolve, dirname } from "node:path";

const pkgRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const read = (p: string) => readFileSync(resolve(pkgRoot, p), "utf8");

describe("PWA manifest is linked (audit U6) — source templates", () => {
  it("app.html links the manifest with a base-path-correct href", () => {
    const html = read("src/app.html");
    // %sveltekit.assets% resolves to the base path (empty locally, /app in prod),
    // exactly like the favicon link right above it.
    expect(html).toMatch(
      /<link\s+rel="manifest"\s+href="%sveltekit\.assets%\/manifest\.webmanifest"\s*\/?>/,
    );
  });

  it("the vite manifest declares relative start_url/scope and both icons", () => {
    const cfg = read("vite.config.ts");
    expect(cfg).toMatch(/start_url:\s*"\.\/"/);
    expect(cfg).toMatch(/scope:\s*"\.\/"/);
    expect(cfg).toMatch(/icon-192\.png/);
    expect(cfg).toMatch(/icon-512\.png/);
  });

  it("declares a maskable icon, so Android doesn't box the logo in white", () => {
    // Without one, Chrome on Android treats every icon as legacy: it shrinks it
    // and centres it on a white adaptive-icon background. Reported 2026-09-18 as
    // "a purple square on a white box" — which it was, because the icons were
    // also flat colour (see the file assertions below).
    expect(read("vite.config.ts")).toMatch(/purpose:\s*"maskable"/);
  });

  it("links an apple-touch-icon, so iOS doesn't screenshot the page", () => {
    // iOS never reads the manifest's icons for Add to Home Screen.
    expect(read("src/app.html")).toMatch(
      /<link\s+rel="apple-touch-icon"\s+href="%sveltekit\.assets%\/apple-touch-icon\.png"\s*\/?>/,
    );
  });

  it("the icon files are real artwork, not the flat-colour placeholders", () => {
    // The originals were 545 B and 1879 B: single-colour #7c5cff fills, committed
    // as placeholders in July and shipped for two months. Size is a crude proxy
    // but it is the one that would have caught it — a 512x512 PNG of actual
    // artwork cannot be 2 KB, and a flat fill cannot be 50 KB.
    for (const [file, minBytes] of [
      ["static/icon-192.png", 4_000],
      ["static/icon-512.png", 10_000],
      ["static/icon-512-maskable.png", 10_000],
      ["static/apple-touch-icon.png", 4_000],
    ] as const) {
      const size = readFileSync(resolve(pkgRoot, file)).byteLength;
      expect(size, `${file} looks like a flat-colour placeholder`).toBeGreaterThan(minBytes);
    }
  });
});

// Full artifact assertions run only when a build exists (produced by
// `BASE_PATH=/app pnpm build`). They are the real "artifact check" — the source
// assertions above always run so the suite is green without a prior build.
const buildIndex = resolve(pkgRoot, "build/index.html");
const hasBuild = existsSync(buildIndex);

describe.runIf(hasBuild)("PWA manifest artifact (audit U6) — built output", () => {
  const index = hasBuild ? read("build/index.html") : "";

  it("built index.html links the manifest at the same base as the favicon", () => {
    const manifestHref = index.match(/<link\s+rel="manifest"\s+href="([^"]+)"/)?.[1];
    const faviconHref = index.match(/<link\s+rel="icon"\s+href="([^"]+)"/)?.[1];
    expect(manifestHref, "no manifest link in built index.html").toBeTruthy();
    expect(manifestHref!.endsWith("manifest.webmanifest")).toBe(true);
    // Base-path consistency: the manifest lives beside the favicon.
    const base = (s: string) => s.slice(0, s.lastIndexOf("/"));
    expect(base(manifestHref!)).toBe(base(faviconHref!));
  });

  it("the shell links only the CSS every page needs, the global sheet last", () => {
    const sheets = [...index.matchAll(/<link href="([^"]+\.css)" rel="stylesheet"/g)].map((m) => m[1]!);
    const names = sheets.map((s) => s.replace(/^.*\/([^/.]+)\.[^/]+$/, "$1"));
    expect(names.at(-1)).toBe("0"); // the root layout's: app.css
    const lazy = [...read("src/lib/router/route-modules.ts").matchAll(/pages\/(\w+)\.svelte/g)].map((m) => m[1]!);
    expect(lazy.length).toBeGreaterThan(10);
    expect(names.filter((n) => lazy.includes(n))).toEqual([]);
    expect(names.length, names.join(" ")).toBeLessThanOrEqual(4);
  });

  it("the built manifest has scope, start_url, and icons that exist on disk", () => {
    const manifest = JSON.parse(read("build/manifest.webmanifest")) as {
      start_url?: string;
      scope?: string;
      icons?: { src: string }[];
    };
    expect(manifest.start_url).toBe("./");
    expect(manifest.scope).toBe("./");
    expect(manifest.icons?.length).toBeGreaterThanOrEqual(2);
    for (const icon of manifest.icons ?? []) {
      expect(existsSync(resolve(pkgRoot, "build", icon.src)), `missing icon ${icon.src}`).toBe(true);
    }
  });

  it("the service worker precaches the shell + manifest and registers navigation", () => {
    const sw = read("build/sw.js");
    expect(sw).toMatch(/manifest\.webmanifest/);
    expect(sw).toMatch(/index\.html/);
    expect(sw).toMatch(/NavigationRoute/);
  });

  it("precaches the exact URL the navigation fallback asks for, and no route code", () => {
    // A fallback that is not precached throws while the worker loads, which
    // kills the whole worker (production, 2026-07-17).
    const sw = read("build/sw.js");
    const fallback = sw.match(/createHandlerBoundToURL\)?\("([^"]+)"/)?.[1];
    expect(fallback).toMatch(/^(\/app)?\/index\.html$/);
    const precached = [...sw.matchAll(/"?url"?:\s*"([^"]+)"/g)].map((m) => m[1]!);
    expect(precached.sort()).toEqual(
      [
        fallback!,
        "apple-touch-icon.png",
        "favicon.svg",
        "icon-192.png",
        "icon-512-maskable.png",
        "icon-512.png",
        "manifest.webmanifest",
      ].sort(),
    );
  });

  it("names its release in the exact text installed clients look for", () => {
    // An open tab reads the served sw.js with this regex (servedRevision in
    // pwa/update-health.ts) BEFORE it calls registration.update(), and treats
    // "no match" as "not a service worker". A minifier that writes the same entry
    // as `index.html` in backticks would therefore strand every open tab on its
    // old build. The regex is copied, not imported: it is the one that has already
    // shipped, so loosening ours must not loosen this.
    const shipped = /index\.html"\s*,\s*"?revision"?\s*:\s*"([^"]+)"/;
    expect(read("build/sw.js").match(shipped)?.[1]).toBeTruthy();
  });

  it("updates without asking: the worker skips waiting and claims open tabs", () => {
    const sw = read("build/sw.js");
    expect(sw).toMatch(/skipWaiting\(\)/);
    expect(sw).toMatch(/clientsClaim\(\)/);
  });

  it("the immutable-chunk route is same-origin and never caches opaque responses (R-40)", () => {
    const sw = read("build/sw.js");
    const route = sw.match(/registerRoute\(\(\{[^}]*\}\)\s*=>[^,]*_app\/immutable[^)]*\)/)?.[0] ?? "";
    expect(route, "no /_app/immutable/ route in sw.js").toMatch(/sameOrigin/);
    expect(sw).not.toMatch(/statuses:\s*\[\s*0\s*,\s*200/);
  });
});

describe("service-worker runtime caching (audit R-40) — source", () => {
  it("caches /_app/immutable/ chunks from this origin only, and only 200s", () => {
    const cfg = read("vite.config.ts");
    expect(cfg).toMatch(/sameOrigin\s*&&\s*url\.pathname\.includes\("\/_app\/immutable\/"\)/);
    expect(cfg).toMatch(/cacheName:\s*"app-immutable"[\s\S]*?statuses:\s*\[200\]/);
  });
});
