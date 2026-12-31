// Takes every picture on the landing page from the app itself, with its sample mail, in a hidden browser.
//   1. pnpm --filter @flint/desktop exec vite --port 5199   (the browser preview)
//   2. node site/scripts/shots.mjs [name ...]
// Writes site/public/img/<name>-{light,dark}.webp. Needs cwebp.
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "../..");
const { chromium } = createRequire(join(root, "apps/desktop/package.json"))("playwright");
const BASE = process.env.PREVIEW ?? "http://127.0.0.1:5199";
const OUT = join(root, "site/public/img");
// A Wednesday with a full day, two days before the sample calendar's New Year's Day.
const NOW = new Date("2026-12-30T10:41:00-08:00");
const only = process.argv.slice(2);
const tmp = mkdtempSync(join(tmpdir(), "flint-shots-"));

const click = (p, name) => p.getByRole("button", { name }).first().click();
/** The window buttons macOS draws over the app (main/window.ts trafficLightPosition). */
const lights = (p) => p.evaluate(() => {
  document.body.insertAdjacentHTML("beforeend", ["#ff5f57", "#febc2e", "#28c840"].map((c, i) => `<i style="position:fixed;z-index:99;left:${18 + i * 20}px;top:20px;width:12px;height:12px;border-radius:50%;background:${c}"></i>`).join(""));
});
/** A box around what `find` returns, `pad` larger, at most `max` tall. */
const around = async (locator, { pad = 0, height } = {}) => {
  const b = await locator.boundingBox();
  return { x: b.x - pad, y: b.y - pad, width: b.width + pad * 2, height: height ?? b.height + pad * 2 };
};
/** Only the thing itself: the page draws its shadow. */
const bare = async (locator) => { await locator.evaluate((el) => { el.style.boxShadow = "none"; }); return around(locator); };
/** Where "Q1 roadmap" sits in the panel picture. The event's card points there, as in the app. */
const row = async (p) => { const b = await p.locator("[data-event]", { hasText: "Q1 roadmap" }).boundingBox(); return Math.round(b.y + b.height / 2); };
const ROW = 379;
/** The view beside the sidebar, narrow enough to read in half a page. */
const page = async (p) => {
  await p.setViewportSize({ width: 800, height: 900 });
  await p.waitForTimeout(900);
  const b = await p.locator("main").first().boundingBox();
  return { x: b.x, y: 0, width: b.width, height: 720 };
};
const card = (id, day = 0) => `/panel.html?view=card&event=${encodeURIComponent(`${id}@${day}`)}&at=${NOW.getTime()}`;

/** Each picture: the window's size, the page, what to do there, and which part to keep (nothing: all of it). */
const SHOTS = {
  app: { size: [1360, 800], async go(p) { await p.getByText("Q4 roadmap review").first().click(); await p.mouse.move(1340, 780); await p.waitForTimeout(3500); await lights(p); } },
  calendar: { size: [1360, 800], async go(p) { await click(p, /^Calendar/); await p.waitForTimeout(900); await lights(p); } },
  home: { size: [1600, 1000], async go(p) { await click(p, /^Home/); await p.waitForTimeout(3500); const h = await p.getByRole("heading", { level: 1 }).first().boundingBox(); return { x: h.x - 40, y: h.y - 32, width: 752, height: 900 }; } },
  mail: { size: [1360, 1000], async go(p) { await click(p, /^Japan trip/); await p.getByText("Your ryokan in Kyoto").first().click(); await p.waitForTimeout(4500); return { x: 650, y: 52, width: 710, height: 900 }; } },
  project: { size: [1360, 1000], async go(p) { await click(p, /^Japan trip/); await click(p, "Categories"); await click(p, "Sort"); await p.waitForTimeout(3500); await p.mouse.move(1000, 900); await p.waitForTimeout(400); return { x: 249, y: 0, width: 401, height: 900 }; } },
  receipts: { size: [1360, 900], async go(p) { await click(p, /^More/); await p.waitForTimeout(400); await p.getByText("Read receipts").first().click(); return page(p); } },
  agents: { size: [1360, 900], async go(p) { await click(p, /^Agent activity/); return page(p); } },
  ask: { size: [1280, 800], async go(p) { await click(p, /^Ask Penfold/); await p.waitForTimeout(500); await p.keyboard.type("What's the latest on Cycle 3?"); await p.keyboard.press("Enter"); await p.waitForTimeout(3500); return around(p.locator("[data-ask-panel]")); } },
  panel: { size: [344, 720], url: "/panel.html?view=panel", async go(p) { await click(p, /show only the week/); await click(p, "Yes"); await p.waitForTimeout(900); await click(p, /^(Dismiss|Close)/); await p.mouse.move(2, 2); await p.waitForTimeout(700); if (await row(p) !== ROW) throw new Error(`the row moved to ${await row(p)}: update ROW`); } },
  event: { size: [358, 640], url: card("roadmap"), clear: true, async go(p) { await p.locator("[style*='--arrow']").evaluate((el, y) => el.style.setProperty("--arrow", `${y}px`), ROW); } },
  new: { size: [540, 760], url: "/panel.html?view=card&new=1", clear: true, async go(p) { await p.keyboard.type("Coffee with Sofia 3pm at Blue Bottle"); await click(p, /^Calendar: /); await p.waitForTimeout(300); await p.getByText("Personal", { exact: true }).last().click(); await p.waitForTimeout(900); return bare(p.getByRole("dialog")); } },
  reminder: { size: [568, 112], url: "/panel.html?view=alert&event=roadmap%400", clear: true, async go(p) { return bare(p.getByRole("alertdialog")); } },
};

const browser = await chromium.launch();
async function take(name, theme) {
  const { size: [width, height], url = "/", clear = false, go } = SHOTS[name];
  const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 2, colorScheme: theme, timezoneId: "America/Los_Angeles", locale: "en-US", reducedMotion: "reduce" });
  const p = await context.newPage();
  await p.clock.setFixedTime(NOW);
  await p.goto(BASE + url);
  await p.waitForTimeout(1800);
  const clip = await go?.(p);
  const png = join(tmp, `${name}-${theme}.png`);
  await p.screenshot({ path: png, clip: clip ?? undefined, omitBackground: clear });
  await context.close();
  execFileSync("cwebp", ["-quiet", "-q", "88", "-alpha_q", "100", "-m", "6", png, "-o", join(OUT, `${name}-${theme}.webp`)]);
}
const names = Object.keys(SHOTS).filter((n) => only.length === 0 || only.includes(n));
const failed = [];
for (const name of names) await Promise.all(["light", "dark"].map((t) => take(name, t).catch((e) => failed.push(`${name}-${t}: ${e.message.split("\n")[0]}`))));
await browser.close();
rmSync(tmp, { recursive: true, force: true });
console.log(failed.length ? failed.join("\n") : `${names.length * 2} pictures in ${OUT}`);
process.exitCode = failed.length ? 1 : 0;
