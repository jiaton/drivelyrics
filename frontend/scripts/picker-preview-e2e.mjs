// The "Wrong lyrics?" picker's preview at the song's playback time (car + phone, EN + ZH):
// it opens on the line playing now and follows it; scrolling by hand (wheel on the car,
// a touch drag on the phone) stops following and "Now" brings it back; paused shows
// "Paused at"; untimed lyrics open at the top; a candidate whose lyrics end well before
// the current position says so in the list. Also counts React commits while following.
// Setup: backend/tests/fixtures/picker_provider.py as NetEase and LRCLIB, a disposable
// backend with DEV_LOGIN, a preview build, BASE pointing at it (AGENTS.md, Testing).
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { chromium } from "playwright";

const base = new URL(process.env.BASE);
const url = (path) => new URL(path, base).href;
const SHOTS = process.env.SHOTS ?? "shots";
mkdirSync(SHOTS, { recursive: true });
const line = (n) => `Line ${String(n).padStart(2, "0")}`; // line n plays from 2 + 6(n−1) s
const TEXT = {
  en: { wrong: "Wrong lyrics?", now: "Now", paused: "Paused at 1:35", ends: "Lyrics end at 0:38", back: "Back", noTiming: "No timing" },
  zh: { wrong: "歌词不对？", now: "当前", paused: "暂停于 1:35", ends: "歌词到 0:38 结束", back: "返回", noTiming: "无时间轴" },
};
const FLOWS = [
  { name: "car", viewport: { width: 1180, height: 800 }, mobile: false },
  { name: "phone", viewport: { width: 390, height: 844 }, mobile: true },
].flatMap((v) => ["en", "zh"].map((lang) => ({ ...v, lang, id: `${lang}-${v.name}` })))
  .filter((f) => !process.env.ONLY || process.env.ONLY.split(",").includes(f.id));

// Counts React commits (the DevTools hook React looks for at startup), and the stream's
// snapshots: each re-renders the lyrics screen and the open picker, as before this change.
const COMMIT_COUNTER = () => {
  window.__commits = 0;
  window.__snapshots = 0;
  const add = EventSource.prototype.addEventListener;
  EventSource.prototype.addEventListener = function (type, fn, opts) {
    return add.call(this, type, type === "now-playing" ? (e) => { window.__snapshots++; fn(e); } : fn, opts);
  };
  window.__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
    supportsFiber: true, renderers: new Map(), inject: () => 1, checkDCE() {},
    onScheduleFiberRoot() {}, onCommitFiberUnmount() {}, onPostCommitFiberRoot() {},
    // Also which components rendered in each commit (React DevTools' way: a subtree whose
    // child is the same fiber as before was skipped; a function fiber did work if flagged).
    onCommitFiberRoot(_id, root) {
      window.__commits++;
      const names = [];
      const walk = (next) => {
        for (let f = next; f; f = f.sibling) {
          const prev = f.alternate;
          if (typeof f.type === "function" && (!prev || f.flags & 1)) names.push(f.type.displayName || f.type.name);
          if (!prev || f.child !== prev.child) walk(f.child);
        }
      };
      if (root.current.alternate && root.current.child !== root.current.alternate.child) walk(root.current.child);
      (window.__rendered ??= []).push(names.slice(0, 10).join(","));
    },
  };
};

const browser = await chromium.launch();
try {
  for (const flow of FLOWS) {
    const T = TEXT[flow.lang];
    const ctx = await browser.newContext({ viewport: flow.viewport, isMobile: flow.mobile, hasTouch: flow.mobile, deviceScaleFactor: flow.mobile ? 3 : 1 });
    await ctx.addInitScript((lang) => localStorage.setItem("lang", lang), flow.lang);
    await ctx.addInitScript(COMMIT_COUNTER);
    const api = async (method, path, data, headers) => {
      const r = await ctx.request.fetch(url(path), { method, data, headers });
      assert.ok(r.ok(), `${method} ${path}: ${r.status()}`);
      return r.json();
    };
    await api("POST", "/api/auth/dev-login", { email: `picker-${randomUUID()}@example.test` });
    await api("PUT", "/api/preferences", { sync_offset_ms: 0, show_translation: true });
    const { token } = await api("POST", "/api/feed/tokens", { name: "picker e2e" });
    await api("PUT", "/api/now-playing/source", { source: "feed" });
    const push = (body) => api("POST", "/api/feed/v1/now-playing", { playing: true, title: "Harbor Lanterns", artist: "Paper Boats", duration_ms: 180_000, ...body },
      { Authorization: `Bearer ${token}` });

    const page = await ctx.newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(url("/"));
    await push({ position_ms: 62_000 }); // line 11 (62 s) — line 12 at 68 s
    await page.locator(".lyrics-line.active .lyrics-line-text").getByText(line(11), { exact: false }).waitFor()
      .catch(async (e) => { await page.screenshot({ path: `${SHOTS}/${flow.id}-FAILED-lyrics.png` }); throw e; });

    const dialog = page.getByRole("dialog");
    const current = dialog.locator(".preview-line[data-current] .preview-line-text");
    const viewport = dialog.locator(".mantine-ScrollArea-viewport");
    const inView = (loc) => loc.evaluate((el) => {
      const v = el.closest(".mantine-ScrollArea-viewport").getBoundingClientRect();
      const r = el.getBoundingClientRect();
      return r.top >= v.top - 1 && r.bottom <= v.bottom + 1;
    });
    const openCandidate = async (name) => {
      await dialog.getByText(name, { exact: true }).first().click();
      await dialog.getByText(/Line 01/).first().waitFor();
    };

    // 1. Playing mid-track: opens on line 11 with context above, then moves to line 12.
    await page.getByRole("button", { name: T.wrong }).click();
    await openCandidate("Harbor Lanterns");
    await current.getByText(line(11)).waitFor();
    assert.ok(await inView(current), "current line in view");
    assert.ok(await inView(dialog.locator(".preview-line-text").getByText(line(10))), "a line of context above in view");
    assert.ok(await dialog.getByRole("button", { name: T.now, exact: true }).count() === 0, "no Now button while following");
    const before = await page.evaluate(() => [window.__commits, window.__snapshots]);
    await page.screenshot({ path: `${SHOTS}/${flow.id}-playing.png` });
    await current.getByText(line(12)).waitFor({ timeout: 10_000 });
    await page.waitForTimeout(500);
    const [commits, snapshots] = (await page.evaluate(() => [window.__commits, window.__snapshots])).map((n, k) => n - before[k]);
    if (commits) console.log(`${flow.id}: rendered in those commits:`, await page.evaluate((n) => window.__rendered.slice(n), before[0]));
    console.log(`${flow.id}: while following line 11 → 12: ${commits} React commits, ${snapshots} stream snapshots`);
    assert.ok(await inView(current), "followed to line 12");
    await page.screenshot({ path: `${SHOTS}/${flow.id}-playing-next.png` });

    // 2. The reader scrolls: following stops, "Now" jumps back.
    const box = await viewport.boundingBox();
    if (flow.mobile) {
      const cdp = await ctx.newCDPSession(page);
      // A finger dragging down (real touch events: the browser scrolls the viewport itself).
      const x = Math.round(box.x + box.width / 2);
      let y = Math.round(box.y + box.height * 0.3);
      await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
      for (let k = 0; k < 12; k++) {
        y += 25;
        await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x, y }] });
        await page.waitForTimeout(16);
      }
      await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    } else {
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.wheel(0, -600);
    }
    const nowButton = dialog.getByRole("button", { name: T.now, exact: true });
    await nowButton.waitFor();
    await page.waitForTimeout(1_500); // a touch fling glides on
    const top = await viewport.evaluate((el) => el.scrollTop);
    await current.getByText(line(13)).waitFor({ timeout: 10_000 }); // the mark still moves…
    assert.equal(await viewport.evaluate((el) => el.scrollTop), top, "…but the view stays where the reader put it");
    assert.ok(!(await inView(current)), "current line scrolled away");
    await page.screenshot({ path: `${SHOTS}/${flow.id}-scrolled.png` });
    await nowButton.click();
    await page.waitForTimeout(800); // the glide back
    assert.ok(await inView(current), "Now brought the current line back");
    assert.ok(await nowButton.count() === 0, "following again");

    // 3. Paused: stays at the paused line and says so.
    await push({ playing: false, position_ms: 95_000 }); // line 16 (92 s)
    await dialog.getByText(T.paused).waitFor();
    await current.getByText(line(16)).waitFor();
    await page.waitForTimeout(2_000);
    await current.getByText(line(16)).waitFor({ timeout: 100 });
    assert.ok(await inView(current), "paused line in view");
    await page.screenshot({ path: `${SHOTS}/${flow.id}-paused.png` });

    // 4. The list says when a previewed candidate's lyrics end well before now (0:38 < 1:35).
    await dialog.getByRole("button", { name: T.back }).click();
    await openCandidate("Harbor Lanterns (Short Mix)");
    await dialog.getByRole("button", { name: T.back }).click();
    await dialog.getByText(T.ends).waitFor();
    // On its own line under the artist, so the title keeps its width.
    const endsBox = await dialog.getByText(T.ends).boundingBox();
    const row = dialog.locator("a, button").filter({ has: page.getByText(T.ends) });
    const titleBox = await row.getByText("Harbor Lanterns (Short Mix)", { exact: true }).boundingBox();
    assert.ok(endsBox.y >= titleBox.y + titleBox.height - 1, "lyrics-end note under the title");
    // The note takes no width from the title: it gets as much as the row without one.
    const labelWidth = (r) => r.locator(".mantine-NavLink-label").evaluate((el) => el.clientWidth);
    const plain = dialog.locator("a, button").filter({ has: page.getByText("Harbor Lanterns", { exact: true }) });
    assert.ok(await labelWidth(row) >= (await labelWidth(plain)) - 1, "title narrower than in a row without the note");
    await page.screenshot({ path: `${SHOTS}/${flow.id}-list.png` });

    // 5. Untimed: from the top, the "No timing" mark, nothing highlighted, no "Now".
    await push({ position_ms: 62_000 });
    await openCandidate("Harbor Lanterns (Demo)");
    await dialog.getByText(T.noTiming, { exact: true }).waitFor();
    await page.waitForTimeout(1_000);
    assert.equal(await viewport.evaluate((el) => el.scrollTop), 0, "untimed opens at the top");
    assert.equal(await dialog.locator(".preview-line[data-current]").count(), 0, "nothing marked");
    assert.equal(await dialog.getByRole("button", { name: T.now, exact: true }).count(), 0, "no Now button");
    await page.screenshot({ path: `${SHOTS}/${flow.id}-untimed.png` });

    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
    assert.ok(!overflow, "no sideways overflow");
    assert.deepEqual(errors, []);
    console.log(`${flow.id}: ok`);
    await ctx.close();
  }
} finally {
  await browser.close();
}
