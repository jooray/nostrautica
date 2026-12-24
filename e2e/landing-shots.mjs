/**
 * Captures the landing page's phone screenshots (web/assets/screenshots/<lang>/),
 * in every language the page speaks, light and dark, from the real app.
 *
 *   node e2e/orchestrator.mjs landing            (SHOT_LOCALES=sk,cs to narrow it)
 *
 * Separate from screenshot-refresh.mjs, which documents every step of the guides and
 * therefore has to show empty and pending states. These six pictures are the first
 * thing a visitor sees: they show matches with reasons, from landing-fixture.mjs.
 *
 * A missing element FAILS the run. A landing page with an old or a half-loaded
 * picture is worse than a red script. Needs `cwebp` on PATH.
 */
import { chromium } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { EVENT_TITLE, ORGANIZER, PENDING, VIEWER, landingCopy } from "./local-infra/landing-fixture.mjs";

const LOCALE = process.env.LOCALE ?? "en";
const BASE_URL = process.env.NOSTRAUTICA_URL ?? "http://127.0.0.1:4173";
const OUT = join(
  process.env.LANDING_SHOTS_DIR ?? resolve(dirname(fileURLToPath(import.meta.url)), "../web/assets/screenshots"),
  LOCALE,
);
const TMP = mkdtempSync(join(tmpdir(), "nostrautica-landing-"));
const copy = landingCopy(LOCALE);

mkdirSync(OUT, { recursive: true });
const browser = await chromium.launch({
  args: [
    "--disable-features=LocalNetworkAccessChecks,PrivateNetworkAccessSendPreflights,PrivateNetworkAccessRespectPreflightResults",
    "--ignore-certificate-errors",
  ],
});

async function person() {
  const ctx = await browser.newContext({
    viewport: { width: 390, height: 844 },
    // The phones on the page are 240 CSS px wide; 1.5x of 390 covers a 2x screen.
    deviceScaleFactor: 1.5,
    ignoreHTTPSErrors: true,
    baseURL: BASE_URL,
    locale: LOCALE,
    timezoneId: "Europe/Bratislava",
  });
  await ctx.addInitScript((lang) => {
    localStorage.setItem("nostrautica:lang", lang);
    localStorage.setItem("nostrautica:theme", "light");
  }, LOCALE);
  ctx.setDefaultNavigationTimeout(120_000); // a busy machine is slow, not broken
  return ctx.newPage();
}

async function shoot(page, stem) {
  for (const theme of ["light", "dark"]) {
    // Every colour hangs off data-theme, so no reload is needed (theme.svelte.ts).
    await page.evaluate((t) => document.documentElement.setAttribute("data-theme", t), theme);
    await page.waitForTimeout(400);
    const png = join(TMP, `${stem}-${theme}.png`);
    await page.screenshot({ path: png });
    execFileSync("cwebp", ["-quiet", "-q", "82", png, "-o", join(OUT, `${stem}-${theme}.webp`)]);
  }
  await page.evaluate(() => document.documentElement.setAttribute("data-theme", "light"));
  console.log(`  [${LOCALE}] ${stem}`);
}

/** Reload until `locator` shows: relays and the job queue have no fixed latency. */
async function until(page, locator, maxMs = 90_000) {
  const end = Date.now() + maxMs;
  for (;;) {
    try {
      await locator.first().waitFor({ timeout: 12_000 });
      return;
    } catch (e) {
      if (Date.now() > end) {
        await page.screenshot({ path: join(tmpdir(), `nostrautica-landing-failed-${LOCALE}.png`) });
        throw e;
      }
      await page.reload();
    }
  }
}

async function join_(page, naddr, name, bio) {
  await page.goto(`/#/e/${naddr}/join`);
  await page.locator("#n").fill(name);
  await page.locator("#a").fill(bio);
  await page.locator(".card").last().locator("button.primary").click();
  await page.locator("#sk").waitFor({ state: "detached", timeout: 30_000 });
}

async function main() {
  const olga = await person();
  await olga.goto("/#/login");
  await olga.locator("#nm").fill(ORGANIZER);
  await olga.locator(".card").last().locator("button.primary").click();
  await olga.waitForTimeout(2000);

  await olga.goto("/#/create");
  await olga.locator("#t").fill(EVENT_TITLE);
  await olga.locator("#s").fill(copy.summary);
  await olga.locator("#st").fill("2027-05-22T18:00");
  await olga.locator("#en").fill("2027-05-22T22:00");
  await olga.locator("#loc").fill(copy.location);
  await olga.locator("#lang").click(); // the matching writes its reasons in this language
  await olga.locator(`#lang-opt-${LOCALE}`).click();
  await olga.locator("#talks").selectOption("on");
  await olga.locator("label.toggle").last().click();
  await olga.locator("button.primary").last().click();
  await olga.locator("#t").waitFor({ state: "detached", timeout: 60_000 });
  const naddr = (await olga.locator(".mono").first().innerText()).match(/#\/e\/([^/\s]+)/)?.[1];
  if (!naddr) throw new Error("no naddr on the created screen");

  await olga.goto(`/#/e/${naddr}/settings`);
  const attach = olga.locator(".coord-card button.primary");
  await until(olga, attach);
  await attach.first().click();
  await olga.locator(".coord-card").first().waitFor({ state: "detached", timeout: 60_000 }).catch(() => {});
  await olga.waitForTimeout(1500);

  await olga.goto("/#/");
  await olga.goto(`/#/e/${naddr}/settings`);
  // The attached coordinator's card is the one naming its public key in a paragraph.
  const attached = olga.locator(".card:has(> p.muted > span.mono)");
  await until(olga, attached);
  await olga.waitForTimeout(3000); // its announcement (name, features) loads after
  await attached.first().evaluate((el) => window.scrollTo(0, el.getBoundingClientRect().top + window.scrollY - 76));
  await shoot(olga, "coordinator");

  const members = [{ name: VIEWER, bio: copy.viewerBio }, ...copy.people];
  for (const m of members) {
    m.page = await person();
    await join_(m.page, naddr, m.name, m.bio);
  }
  // By name: the row just approved can still be on screen when the next one is due.
  for (const m of members) {
    const approve = olga.locator("#join-requests ~ .stack .card").filter({ hasText: m.name }).locator("button.primary");
    await olga.goto("/#/");
    await olga.goto(`/#/e/${naddr}/admin`);
    await until(olga, approve);
    await approve.first().click();
    await olga.waitForTimeout(2500);
  }

  // Written intros: no transcription needed, and the text tab is always the last one.
  for (const m of members) {
    await m.page.goto(`/#/e/${naddr}/record`);
    const tabs = m.page.locator('[role="group"][aria-labelledby="mode-label"] button');
    await until(m.page, tabs.nth(2));
    await tabs.last().click();
    await m.page.locator("textarea").first().fill(m.bio);
    const ack = m.page.locator('input[type="checkbox"]');
    if (await ack.count()) await ack.first().check();
    await m.page.locator("button.primary").last().click();
    await m.page.waitForTimeout(1500);
  }

  // The event page as somebody with the link sees it, before signing in.
  const guest = await person();
  await guest.goto(`/#/e/${naddr}`);
  await until(guest, guest.getByText(copy.summary));
  await guest.waitForTimeout(1200);
  await shoot(guest, "event");

  const nina = members[0].page;
  await nina.goto(`/#/e/${naddr}/attendees`);
  await until(nina, nina.locator("article.entry").nth(2), 180_000);
  await until(nina, nina.locator("article.entry", { hasText: copy.people[0].why }), 180_000);
  // The member tabs: "Visitor" over somebody's own matches would be a wrong picture.
  await until(nina, nina.locator("nav.event-nav button").nth(3)); // a visitor has three
  await nina.waitForTimeout(1200);
  await shoot(nina, "matches");

  await nina.locator("article.entry button.who").first().click();
  await nina.locator(".card h1").first().waitFor({ timeout: 15_000 });
  // The reason and the openers are the point of this picture, not the profile above them.
  const why = nina.locator(".card.match");
  await why.waitFor();
  await nina.waitForTimeout(4000); // the follow list and the starters settle
  await why.evaluate((el) => window.scrollTo(0, el.getBoundingClientRect().top + window.scrollY - 76));
  await shoot(nina, "person");

  for (const name of PENDING) await join_(await person(), naddr, name, copy.pendingBio);
  await olga.goto("/#/");
  await olga.goto(`/#/e/${naddr}/admin`);
  const waiting = olga.locator("#join-requests ~ .stack .card button.primary");
  await until(olga, waiting.nth(1));
  await olga.waitForTimeout(1500);
  await waiting.first().scrollIntoViewIfNeeded();
  await shoot(olga, "requests");

  await nina.goto("/#/me");
  await nina.waitForTimeout(1500);
  await nina.evaluate(() => window.scrollTo(0, 0));
  await shoot(nina, "me");
}

try {
  await main();
} finally {
  await browser.close();
  rmSync(TMP, { recursive: true, force: true });
}
