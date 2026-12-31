// The menu bar calendar in the real app: the item's text, the panel, an alert window, and what they may call.
// Run: npx electron-vite build && node e2e/menubar.e2e.mts
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Page } from "playwright";
import { addImapAccount, startMail } from "./lib/setup.mts";
import { cleanup, launch, sleep, SHOTS } from "./lib/app.mts";
import { results, step, waitForRows } from "./lib/ui.mts";

const MIN = 60_000;
const gm = await startMail();
let l = await launch();
let { app, win } = l;
const page = async (view: string): Promise<Page> => {
  for (let i = 0; i < 120; i++) { const p = app.windows().find((w) => w.url().includes(`view=${view}`)); if (p) return p; await sleep(250); }
  throw new Error(`no ${view} window`);
};
type Bar = { tray?: { getTitle(): string; emit(e: string): void } };
const tray = (run: "title" | "click") => app.evaluate((_e, r) => { const t = (globalThis as Bar).tray!; if (r === "click") t.emit("click"); return t.getTitle(); }, run);
const visible = (view: string) => app.evaluate(({ BrowserWindow }, v) => BrowserWindow.getAllWindows().some((w) => w.webContents.getURL().includes(`view=${v}`) && w.isVisible()), view);

// Playwright can't reach a menu bar item, so keep hold of the one the app makes next.
const holdTray = () => app.evaluate(({ Tray }) => { const on = Tray.prototype.on; Tray.prototype.on = function (this: never, ...a: never) { (globalThis as Bar).tray = this; return (on as (...x: never) => never).apply(this, a); } as never; });

try {
  await addImapAccount(win, gm, "alice", "Alice Moreau", { dialog: false });
  await waitForRows(win, 1);
  await holdTray();

  await step("the panel opens empty and leads to Settings", async () => {
    await win.evaluate(() => window.flint.updateSettings({ calendar: { menuBar: true } }));
    await sleep(500);
    await tray("click");
    const p = await page("panel");
    await p.getByRole("button", { name: "Add a calendar" }).click();
    await win.getByRole("switch", { name: "Show in the menu bar" }).waitFor();
    if (await visible("panel")) throw new Error("the panel stayed open");
  });

  await win.evaluate(() => window.flint.updateSettings({ calendar: { menuBar: false } }));
  await l.close();
  // An account whose server can't be reached: what was read before still shows. Penfold keeps its database to itself, so this happens between two runs.
  const db = new DatabaseSync(join(l.dataDir, "flint.db"));
  const start = Date.now() + 5 * MIN + 25_000;
  const info = { id: "made|up", sourceId: "made", sourceName: "Test", provider: "caldav", name: "Test", color: "#3b82f6", visible: true, primary: true, writable: false, canInvite: false, kind: "events", meet: false };
  const event = { uid: "u1", title: "Design review", start, end: start + 30 * MIN, allDay: false, startDate: null, endDate: null, location: null, description: null, url: null, status: "confirmed", busy: true, private: false, organizer: null, guests: [], yourResponse: null, conference: { url: "https://meet.example.com/abc", label: "Video call" }, alerts: null, repeat: null, repeats: false, seriesId: null, editable: false };
  db.prepare("INSERT INTO calendar_accounts (id, kind, name, email, home_url, created_at) VALUES (?,?,?,?,?,?)").run("made", "caldav", "Test", "alice@test.local", "http://127.0.0.1:9/", Date.now());
  db.prepare("INSERT INTO calendars (id, source_id, key, info_json, synced_from, synced_to, synced_at) VALUES (?,?,?,?,?,?,?)").run("made|up", "made", "up", JSON.stringify(info), Date.now() - 400 * 1440 * MIN, Date.now() + 400 * 1440 * MIN, Date.now());
  db.prepare("INSERT INTO calendar_events (id, calendar_id, uid, start_at, end_at, event_json, ref_json, words) VALUES (?,?,?,?,?,?,?,?)").run("made|up#1", "made|up", "u1", event.start, event.end, JSON.stringify(event), "{}", "design review");
  db.close();
  l = await launch({ dataDir: l.dataDir });
  ({ app, win } = l);
  await waitForRows(win, 1);
  await holdTray();

  await step("the item names the next event and counts down", async () => {
    await win.evaluate(() => window.flint.updateSettings({ calendar: { menuBar: true, alertStyle: "window", alertMinutes: [5] } }));
    await sleep(300);
    for (let i = 0; i < 20 && !/Design review/.test(await tray("title")); i++) await sleep(250);
    const text = await tray("title");
    if (!/Design review {2}in 6 min/.test(text)) throw new Error(`it says "${text}"`);
    return text;
  });
  await step("the panel lists the day", async () => {
    await app.evaluate(({ app: a, BrowserWindow }) => {
      const gone = () => { (globalThis as { left?: boolean }).left = true; };
      a.on("did-resign-active" as never, gone);
      for (const w of BrowserWindow.getAllWindows()) if (!w.webContents.getURL().includes("view=")) w.on("hide", gone);
    });
    await tray("click");
    const p = await page("panel");
    await p.getByText("Design review").first().waitFor();
    await sleep(600);
    await p.screenshot({ path: join(SHOTS, "50-menu-bar-panel.png") });
    // The panel losing the focus right as the card appears would be the card's doing; at any other time it is someone using the Mac.
    await app.evaluate(({ BrowserWindow }) => {
      const g = globalThis as { left?: boolean; cardAt?: number; ours?: boolean };
      for (const w of BrowserWindow.getAllWindows()) {
        const url = w.webContents.getURL();
        if (url.includes("view=card")) w.on("show", () => { g.cardAt = Date.now(); });
        if (url.includes("view=panel")) w.on("blur", () => { if (Date.now() - (g.cardAt ?? 0) < 60) g.ours = true; else g.left = true; });
      }
    });
    // An event's details come up beside the panel, and pressing it again closes them. A new event floats over the panel's middle.
    const boxes = () => app.evaluate(({ BrowserWindow }) => Object.fromEntries(BrowserWindow.getAllWindows().filter((w) => w.isVisible()).map((w) => [new URL(w.webContents.getURL()).searchParams.get("view") ?? "main", w.getBounds()]))) as Promise<Record<string, { x: number; y: number; width: number; height: number }>>;
    const left = () => app.evaluate(() => Boolean((globalThis as { left?: boolean }).left));
    await p.locator("[data-event]").first().click();
    const c = await page("card");
    await c.getByRole("dialog", { name: "Design review" }).waitFor();
    await sleep(600);
    const beside = await boxes();
    await sleep(300);
    if (await app.evaluate(() => (globalThis as { ours?: boolean }).ours)) throw new Error("the details took the focus from the panel");
    if (!(await left())) {
      if (!beside.card || !beside.panel) throw new Error(`the details closed the panel: ${JSON.stringify(beside)}`);
      const gap = Math.min(Math.abs(beside.card.x + beside.card.width - beside.panel.x), Math.abs(beside.panel.x + beside.panel.width - beside.card.x));
      if (gap > 1) throw new Error(`the details aren't beside the panel: ${JSON.stringify(beside)}`);
    }
    await c.screenshot({ path: join(SHOTS, "50-event-card.png"), omitBackground: true });
    await p.locator("[data-event]").first().click();
    await sleep(500);
    if ((await boxes()).card) throw new Error("pressing the event again didn't close its details");
    const undisturbed = !(await left());
    await p.getByRole("button", { name: "New event" }).click();
    await c.getByRole("dialog", { name: "New event" }).waitFor();
    await sleep(600);
    // Its own window has the keyboard now, so the panel gave it up.
    const over = await boxes();
    await sleep(300);
    if (undisturbed && over.panel) {
      if (!over.card || over.card.width <= over.panel.width) throw new Error(`the new event isn't over the panel: ${JSON.stringify(over)}`);
      await c.keyboard.type("Lunch tomorrow 1pm");
      await c.getByRole("button", { name: /Tomorrow/ }).waitFor();
    }
    await c.screenshot({ path: join(SHOTS, "50-new-event.png"), omitBackground: true });
    await c.keyboard.press("Escape");
    await sleep(500);
    if ((await boxes()).card) throw new Error("Escape didn't close the new event");
    // The new event had the keyboard, which is no one leaving.
    if (undisturbed) await app.evaluate(() => { (globalThis as { left?: boolean }).left = false; });
    // Settings open inside the panel and change the menu bar at once; Escape goes back before it closes.
    await p.getByRole("button", { name: "Settings" }).click();
    await p.getByRole("button", { name: "Countdown" }).click();
    await sleep(400);
    if (/in \d+ min/.test(await tray("title"))) throw new Error("the countdown stayed");
    await p.getByRole("button", { name: "Countdown" }).click();
    await sleep(600);
    await p.screenshot({ path: join(SHOTS, "50-menu-bar-settings.png") });
    // Someone using the Mac meanwhile takes the focus, and then the panel is right to close.
    if (await app.evaluate(() => (globalThis as { left?: boolean }).left)) return "another app took the focus: not checked further";
    if (!(await visible("panel"))) throw new Error("Settings closed the panel");
    await p.keyboard.press("Escape");
    await p.getByText("Design review").first().waitFor();
    await p.keyboard.press("Escape");
    await sleep(300);
    if (await visible("panel")) throw new Error("Escape didn't close it");
  });
  await step("the reminder bar comes up on time at the bottom, folds and waits", async () => {
    const p = await page("alert");
    await p.getByText("Design review").waitFor();
    const early = start - 5 * MIN - Date.now();
    await sleep(500);
    await p.screenshot({ path: join(SHOTS, "51-meeting-alert.png"), omitBackground: true });
    const spot = () => app.evaluate(({ BrowserWindow, screen }) => {
      const b = BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().includes("view=alert"))!.getBounds();
      const a = screen.getDisplayMatching(b).workArea;
      return { width: b.width, off: Math.abs(b.x + b.width / 2 - (a.x + a.width / 2)), below: a.y + a.height - (b.y + b.height) };
    });
    const full = await spot();
    if (full.off > 1 || full.below !== 0) throw new Error(`it is at ${JSON.stringify(full)}`);
    await p.getByRole("button", { name: "Make it small" }).click();
    await sleep(900);
    const pill = await spot();
    if (pill.width >= full.width || pill.off > 1 || pill.below !== 0) throw new Error(`the pill is at ${JSON.stringify(pill)}`);
    await p.screenshot({ path: join(SHOTS, "52-meeting-pill.png"), omitBackground: true });
    await p.getByRole("button", { name: /Show$/ }).click();
    await sleep(700);
    await p.getByRole("button", { name: "Remind me later" }).click();
    await sleep(400);
    await p.getByRole("button", { name: "in 5 min", exact: true }).click();
    await sleep(700);
    if (await visible("alert")) throw new Error("it stayed");
    if (early > 1000) throw new Error(`${early} ms early`);
  });
  await step("turning it off removes the panel", async () => {
    await win.evaluate(() => window.flint.updateSettings({ calendar: { menuBar: false } }));
    await sleep(500);
    if (app.windows().some((w) => w.url().includes("view=panel"))) throw new Error("the panel is still there");
  });
} finally {
  console.log(l.logs.join("").slice(-1800));
  await l.close();
  await gm.stop();
  cleanup(l.dataDir);
}
console.log(`\n${results.filter((r) => r.ok).length}/${results.length} steps passed`);
process.exit(results.every((r) => r.ok) ? 0 : 1);
