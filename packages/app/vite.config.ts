import adapter from "@sveltejs/adapter-static";
import { vitePreprocess } from "@sveltejs/vite-plugin-svelte";
import { withPwa } from "@vite-pwa/sveltekit";
import { defineConfig } from "vitest/config";
import type { Plugin } from "vite";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { computeReleaseManifest } from "../../scripts/release-manifest.mjs";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
// The release manifest (§13.9): git identity + package/wire versions + BASE_PATH,
// computed once at build. `swRevision` is deterministic and unique per commit, so
// it drives a reproducible service-worker revision (below) instead of the old
// Date.now().
const basePath = (process.env.BASE_PATH || "") as "" | `/${string}`;
const releaseManifest = computeReleaseManifest({ repoRoot, basePath });
const shellUrl = basePath + "/index.html";
if (releaseManifest.gitSha === "unknown") {
  // Not fatal: swRevision falls back to the build time, so installed PWAs still
  // update. But the artifact cannot be tied to a commit, and the same source
  // rebuilt will look like a new release. Say so in the build log (audit SB-59).
  console.warn(
    `[release] no git commit identity for this build; release ${releaseManifest.releaseId}, ` +
      `service-worker revision ${releaseManifest.swRevision} (build-time fallback)`,
  );
}

/**
 * Leave the lazy pages out of the server build. It exists only to render the empty
 * shell (`ssr = false`), but SvelteKit 3 links the CSS of every page it finds there
 * into index.html, ahead of the global sheet: each first visit would download all
 * of it, and rules of equal weight would resolve in another order than they do
 * when a page brings its own CSS along. pwa-manifest.test.ts pins the result.
 */
const lazyPagesOutOfTheShell: Plugin = {
  name: "nostrautica:lazy-pages-out-of-the-shell",
  apply: "build",
  enforce: "pre",
  applyToEnvironment: (env) => env.name === "ssr",
  load: (id) => (/\/src\/lib\/pages\/[^/?]+\.svelte$/.test(id) ? "" : null),
};

export default defineConfig({
  define: {
    __RELEASE_MANIFEST__: JSON.stringify(releaseManifest),
  },
  build: {
    // Vite 7's default, written down: Vite 8 moved its own up (Chrome 111,
    // Firefox 114, Safari 16.4), and a dependency update must not decide which
    // browsers the app supports. Raise it on purpose.
    target: ["chrome107", "edge107", "firefox104", "safari16"],
  },
  resolve: {
    // SvelteKit 3 no longer defines `$lib`. The matching `paths` are in tsconfig.json.
    alias: { $lib: resolve(repoRoot, "packages/app/src/lib") },
  },
  plugins: [
    lazyPagesOutOfTheShell,
    withPwa({
      preprocess: vitePreprocess(),
      // Static-only output with a single SPA fallback (spec §10.1). Hash routing
      // means every deep link resolves inside this one fallback page — which is
      // exactly what nsite's 404-status fallback requires.
      adapter: adapter({
        fallback: "index.html",
        precompress: false,
        strict: false,
      }),
      // No server routes; everything is client-side hash routing.
      prerender: { entries: [] },
      // Deep links like /#/e/... never hit the server; a single fallback covers all.
      // BASE_PATH lets the same artifact serve from a subdirectory (e.g.
      // https://host/app/) — assets resolve under that prefix.
      paths: { base: basePath, relative: true },
      // Off, as it was before SvelteKit 3 turned hourly polling on: lib/pwa.ts
      // owns update checks, and nothing here reads SvelteKit's own flag.
      version: { pollInterval: 0 },
    },
    // Never stuck on an old version (spec §10.2): autoUpdate sets skipWaiting +
    // clientsClaim; cleanupOutdatedCaches drops stale precaches. The periodic
    // + visibilitychange update checks are wired in the client registration.
    {
      registerType: "autoUpdate",
      generateSW: {
        cleanupOutdatedCaches: true,
        // Precache only the shell + static assets, NOT every JS/CSS chunk (audit
        // §7.4.2). The old glob precached all 30+ content-hashed route chunks
        // (~1.9 MB) on install — including admin/settings/chat/editor code most
        // visitors never open. Route chunks are content-hashed and immutable, so
        // a CacheFirst runtimeCaching rule (below) caches each one the first time
        // it's actually fetched and never serves it stale (a new deploy = a new
        // hash = a cache miss = a fresh fetch). The shell's precached index.html
        // still carries a per-build revision, so its manifest change is what
        // drives the service worker update + auto-refresh — that mechanism is
        // unchanged, only the precache payload shrank.
        // MUST be a `client/`-prefixed pattern: @vite-pwa/sveltekit appends its
        // own `client/**/*.{js,css,...}` default (precaching everything) UNLESS
        // our patterns already include a `client/` entry — so listing only the
        // static shell assets here is what actually keeps the route JS/CSS OUT of
        // the precache. Those are runtime-cached by the rule below.
        globPatterns: ["client/**/*.{ico,png,svg,webmanifest,woff2}"],
        // The plugin adds a `prerendered/**` pattern of its own, which matches
        // nothing here. The exact precache list is pinned in pwa-manifest.test.ts.
        globStrict: false,
        runtimeCaching: [
          {
            // Content-hashed app chunks — safe to cache-first (immutable URLs).
            // OUR chunks only (audit R-40): a path test alone also captured any
            // cross-origin URL containing "/_app/immutable/" (another SvelteKit
            // site's assets, a crafted link), cached its opaque response
            // forever and let it evict the offline shell's chunks from the
            // same 200-entry cache. Same-origin responses are never opaque, so
            // status 0 has no business being cacheable here either.
            urlPattern: ({ url, sameOrigin }: { url: URL; sameOrigin: boolean }) =>
              sameOrigin && url.pathname.includes("/_app/immutable/"),
            handler: "CacheFirst",
            options: {
              cacheName: "app-immutable",
              expiration: { maxEntries: 200, maxAgeSeconds: 60 * 60 * 24 * 30 },
              cacheableResponse: { statuses: [200] },
            },
          },
        ],
        // SPA navigation fallback. adapter-static writes the fallback index.html
        // only into `build/`, but the SW is generated from the client output
        // (which has NO html), so the plugin never precaches the shell — yet it
        // still registers a NavigationRoute to it. That mismatch threw
        // `non-precached-url` at SW load, aborting the whole service worker
        // (prod console 2026-07-17). Explicitly precache the shell and point the
        // fallback at it so `createHandlerBoundToURL` resolves and the SW
        // installs. We precache the explicit `index.html` FILE (not the bare
        // "<base>/" directory): it's a real 200 blob on BOTH deploy targets —
        // nginx and nsite — whereas nsite only serves its SPA fallback for
        // unknown deep paths with a 404 (which a precache fetch would reject),
        // and "<base>/" directory-indexing isn't guaranteed. The per-build
        // `revision` refreshes the shell on deploy (drives auto-update).
        navigateFallback: shellUrl,
        // Ours, not the plugin's default: that one runs after the shell entry is
        // added and rewrites every `*/index.html` to its directory, so the
        // fallback above would name a URL that is not precached and the worker
        // would throw while loading. All we need is the `client/` prefix gone.
        manifestTransforms: [
          (entries) => ({
            manifest: entries
              .filter((e) => e.url.startsWith("client/") || e.url === shellUrl)
              .map((e) => ({ ...e, url: e.url.replace(/^client\//, "") })),
          }),
        ],
      },
      additionalManifestEntries: [
        {
          url: shellUrl,
          // Reproducible per commit (§13.9): the same commit + BASE_PATH builds
          // the same revision, and every commit changes it. Replaces the old
          // `${pkg.version}-${Date.now()}`, which changed on every rebuild.
          // `swRevision`, not `releaseId`: on a tagged commit the latter is
          // the bare tag name, which a re-cut release would share (SB-52).
          revision: releaseManifest.swRevision,
        },
      ],
      // Open tabs read the served sw.js for `index.html",revision:"..."`
      // (pwa/update-health.ts) and refuse to update when it does not match. The
      // minifier writes strings in backticks, which does not match.
      minify: false,
      manifest: {
        name: "Nostrautica",
        short_name: "Nostrautica",
        description: "Meet the right people at events — Nostr-native matchmaking.",
        theme_color: "#0b0b12",
        background_color: "#0b0b12",
        display: "standalone",
        // Relative start_url + scope (audit U6): "./" resolves against the
        // manifest's own location, so the same manifest is install-correct at any
        // base — "/" locally and "/app/" in production — with no BASE_PATH baked in.
        start_url: "./",
        scope: "./",
        id: "./",
        // `any` + a separate `maskable` (audit U6 follow-up, 2026-09-18). An
        // icon with no maskable variant is treated by Android as a legacy icon:
        // the launcher shrinks it and centres it on a WHITE adaptive-icon
        // background, which is what a user reported seeing instead of the logo.
        // A maskable icon is drawn edge-to-edge and cropped to the launcher's
        // shape instead, so it needs its artwork inside the safe zone — the
        // centre circle of 80% diameter — which is why this one is rendered at a
        // smaller scale on the same background rather than being the same file.
        icons: [
          { src: "icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
          { src: "icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
          {
            src: "icon-512-maskable.png",
            sizes: "512x512",
            type: "image/png",
            purpose: "maskable",
          },
        ],
      },
    }),
  ],
  test: {
    environment: "node",
    include: ["src/**/*.test.ts"],
  },
});
