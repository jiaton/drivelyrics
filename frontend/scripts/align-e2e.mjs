// Per-song lyrics timing ("Align", owner 2026-12-13) on the lyrics screen, end to end:
// the feed pushes the fixture provider's "Wheel Of Lanterns" (24 lines, cues every 4 s
// from 1 s) at a known position; the capsule's Align, then a tap on the line being sung,
// must shift the line changes by the expected amount (measured), survive a reload, come
// back with the track after another track, stack with the global offset, clear, and — in
// the `room` flow — reach a room guest as the host's effective offset.
// Same setup as rooms-e2e.mjs (rooms_provider.py as NetEase and LRCLIB, disposable
// backend with DEV_LOGIN, Vite preview). ONLY=en-car,zh-car,en-phone,zh-phone,room;
// SHOTS=dir saves the capsule screenshots.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { chromium } from "playwright";

const base = new URL(process.env.BASE);
const url = (path) => new URL(path, base).href;
const only = process.env.ONLY?.split(",");
const shots = process.env.SHOTS;
if (shots) mkdirSync(shots, { recursive: true });

const WHEEL = "Wheel Of Lanterns";
const HARBOR = "Harbor Lanterns";
const line = (n) => `Lantern line ${n}`; // cue (1 + 4 (n − 1)) s
const cue = (n) => 1_000 + 4_000 * (n - 1);
const TOLERANCE_MS = 450; // the 200 ms tick, the 50 ms rounding, push/stream latency, a loaded NAS

const VIEWPORTS = {
  car: { viewport: { width: 1180, height: 800 } },
  phone: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true },
};
const COPY = {
  en: { timing: "Lyrics timing", align: "Align", cancel: "Cancel", hint: "Tap the line being sung now", thisSong: "This song", allSongs: "All songs",
    clear: "Clear for this song", wrong: "Wrong lyrics?", use: "Use these lyrics", plusSong: "This song 0.25 s earlier", plus: "Lyrics 0.25 s earlier", minus: "Lyrics 0.25 s later" },
  zh: { timing: "歌词偏移", align: "对齐", cancel: "取消", hint: "点击正在唱的那句歌词", thisSong: "这首歌", allSongs: "所有歌曲",
    clear: "重置这首歌", wrong: "歌词不对？", use: "使用这份歌词", plusSong: "这首歌提前 0.25 秒", plus: "歌词提前 0.25 秒", minus: "歌词延后 0.25 秒" },
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const activeText = (page, text) => page.locator(".lyrics-line.active .lyrics-line-text").getByText(text, { exact: true });
/** Resolves with the page's Date.now() when `text` becomes the active line. */
function whenActive(page, text, timeout = 20_000) {
  return page.evaluate(([text, timeout]) => new Promise((resolve, reject) => {
    const start = Date.now();
    const timer = setInterval(() => {
      if (document.querySelector(".lyrics-line.active .lyrics-line-text")?.textContent === text) { clearInterval(timer); resolve(Date.now()); }
      else if (Date.now() - start > timeout) { clearInterval(timer); reject(new Error(`"${text}" never active`)); }
    }, 20);
  }), [text, timeout]);
}
const pageNow = (page) => page.evaluate(() => Date.now());
/** Every now-playing frame the page's stream delivers, with when (page clock) it arrived:
 *  line-change times are measured from the frame, not from the push's answer, so a busy
 *  backend delaying a frame can't read as a timing error. */
function recordFrames() {
  const Native = window.EventSource;
  window.__frames = [];
  window.EventSource = class extends Native {
    constructor(...args) {
      super(...args);
      this.addEventListener("now-playing", (e) => window.__frames.push({ at: Date.now(), np: JSON.parse(e.data) }));
    }
  };
}
/** The first frame of `title` at `positionMs` as just pushed (a re-sent older frame of the
 *  same track has a later progress): its arrival time and progress. */
const frameOf = (page, title, positionMs) => page.waitForFunction(([title, positionMs]) =>
  window.__frames.find((f) => f.np.name === title && f.np.progress_ms >= positionMs && f.np.progress_ms < positionMs + 700),
[title, positionMs]).then((h) => h.jsonValue());
/** Records (page clock) when the next tap on the lyrics lets go; `tapped()` reads it. */
const armTap = (page) => page.evaluate(() => {
  window.__tapAt = null;
  document.querySelector(".lyrics-viewport").addEventListener("pointerup", () => { window.__tapAt = Date.now(); }, { capture: true, once: true });
});
const tapped = (page) => page.waitForFunction(() => window.__tapAt).then((h) => h.jsonValue());
const parseOffset = (text) => Math.round(Number(text.replace("−", "-").replace(/[^\d.+-]/g, "")) * 1000);

function near(actual, expected, what, tolerance = TOLERANCE_MS) {
  console.log(`  ${what}: ${actual} ms (expected ${expected})`);
  assert.ok(Math.abs(actual - expected) <= tolerance, `${what}: ${actual} ms, expected ${expected} ± ${tolerance}`);
}

async function noSideways(page, where) {
  const { doc, vw, capsule } = await page.evaluate(() => {
    const r = document.querySelector(".timing-capsule")?.getBoundingClientRect();
    return { doc: document.documentElement.scrollWidth, vw: window.innerWidth, capsule: r && { left: r.left, right: r.right } };
  });
  assert.ok(doc <= vw, `${where}: page ${doc} px wide in a ${vw} px viewport`);
  if (capsule) assert.ok(capsule.left >= 0 && capsule.right <= vw, `${where}: capsule ${JSON.stringify(capsule)} outside ${vw} px`);
  if (vw === 390) { // phones: the narrowest one too, then back
    await page.setViewportSize({ width: 320, height: 640 });
    await noSideways(page, `${where} at 320 px`);
    await page.setViewportSize({ width: 390, height: 844 });
  }
}

async function account(ctx, lang) {
  const api = async (method, path, data, headers) => {
    const r = await ctx.request.fetch(url(path), { method, data, headers });
    assert.ok(r.ok(), `${method} ${path}: ${r.status()}`);
    return r.json();
  };
  await api("POST", "/api/auth/dev-login", { email: `align-${lang}-${randomUUID()}@example.test` });
  await api("PUT", "/api/preferences", { sync_offset_ms: 0 });
  const { token } = await api("POST", "/api/feed/tokens", { name: "align e2e" });
  await api("PUT", "/api/now-playing/source", { source: "feed" });
  let lastPush = 0;
  /** Pushes a track at `position_ms`; resolves with the time (host clock) the push was answered. */
  const push = async (title, position_ms) => {
    await sleep(Math.max(0, lastPush + 700 - Date.now())); // ≤ 2 pushes a second
    lastPush = Date.now();
    await api("POST", "/api/feed/v1/now-playing", { playing: true, title, artist: "Paper Boats", duration_ms: 120_000, position_ms },
      { Authorization: `Bearer ${token}` });
    return Date.now();
  };
  return { api, push };
}

async function flow(browser, lang, size) {
  const name = `${lang}-${size}`;
  console.log(name);
  const c = COPY[lang];
  const ctx = await browser.newContext({ ...VIEWPORTS[size], locale: lang === "zh" ? "zh-CN" : "en-US" });
  await ctx.addInitScript((lang) => localStorage.setItem("lang", lang), lang);
  await ctx.addInitScript(recordFrames);
  const { api, push } = await account(ctx, lang);
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  let wheelLyrics = null; // the lyrics request for the Wheel track (carries track_offset_ms)
  page.on("request", (r) => { if (r.url().includes("/api/lyrics?") && r.url().includes("Wheel")) wheelLyrics = r.url(); });
  const savedSongOffset = async () => (await api("GET", new URL(wheelLyrics).pathname + new URL(wheelLyrics).search)).track_offset_ms;
  const readout = page.locator(".timing-capsule.show .timing-readout");
  const button = page.getByRole("button", { name: c.timing, exact: true });
  const tapLine = async (n) => {
    const el = page.locator(".lyrics-line", { has: page.getByText(line(n), { exact: true }) });
    if (size === "phone") await el.tap();
    else await el.click();
  };

  await page.goto(url("/"));
  const firstPush = await push(WHEEL, 10_000); // line 3 (9 s) is being sung
  await activeText(page, line(3)).waitFor();
  // No offset yet: line 4 (13 s) about 3 s after the push.
  const t4 = await whenActive(page, line(4));
  assert.equal(await button.locator(".timing-value").count(), 0, "no offset shown before aligning");

  // ---- Align: tap line 5 (17 s) half a second into line 4 — the song is "really" at 17 s.
  await button.click();
  await page.getByRole("button", { name: c.align, exact: true }).click();
  await page.getByText(c.hint).waitFor();
  await noSideways(page, `${name} align mode`);
  if (shots) await page.screenshot({ path: `${shots}/${name}-align-mode.png` });
  await armTap(page);
  await sleep(Math.max(0, t4 + 500 - (await pageNow(page))));
  await tapLine(5);
  const tapAt = await tapped(page);
  await activeText(page, line(5)).waitFor({ timeout: 1_000 });
  const t6p = whenActive(page, line(6));
  await page.getByText(c.hint).waitFor({ state: "detached" }); // align mode over
  // Song offset = 17 s − where the song was at the tap (≈ +3.5 s, beyond the global's
  // ±3 s), shown as this song's. Same machine, so the push's clock is the page's.
  const shown = parseOffset(await readout.locator(".timing-num").textContent());
  near(shown, Math.round((cue(5) - (10_000 + tapAt - firstPush)) / 50) * 50, "per-song offset shown", 300);
  assert.equal(shown % 50, 0, "rounded to 50 ms");
  await readout.getByText(c.thisSong).waitFor();
  await noSideways(page, `${name} per-song`);
  if (shots) await page.screenshot({ path: `${shots}/${name}-per-song.png` });
  if (size === "car") assert.equal(parseOffset(await button.locator(".timing-value").textContent()), shown, "header shows the effective offset");
  near((await t6p) - tapAt, 4_000, "aligned: line 6 after the tap");

  // ---- ± on this song (the global stays 0): +0.25 s.
  await button.click();
  await readout.getByText(c.thisSong).waitFor();
  await page.getByRole("button", { name: c.plusSong, exact: true }).click();
  const song = shown + 250;
  assert.equal(parseOffset(await readout.locator(".timing-num").textContent()), song);
  const t7 = await whenActive(page, line(7));
  near(t7 - tapAt, 8_000 - 250, "after +0.25 s on the song: line 7 after the tap");
  await sleep(1_200); // the debounced save
  assert.equal((await api("GET", "/api/preferences")).sync_offset_ms, 0, "the global is untouched");
  assert.equal(await savedSongOffset(), song, "saved per song");

  // ---- Reload: the same track at a known position gets its timing back.
  await page.reload();
  await push(WHEEL, 30_000); // + song → 33.x s: line 9 (33 s), next (37 s) in 3.x s
  const f1 = await frameOf(page, WHEEL, 30_000);
  await activeText(page, line(9)).waitFor();
  const t10 = await whenActive(page, line(10));
  near(t10 - f1.at, cue(10) - f1.np.progress_ms - song, "after reload: line 10 after the frame");

  // ---- Another track: no song offset; the global's ± here; then back — the song's is back.
  await push(HARBOR, 1_000);
  await activeText(page, "Blue lanterns wake").waitFor();
  assert.equal(await button.locator(".timing-value").count(), 0, "another song: no offset");
  await button.click();
  await readout.getByText(c.allSongs).waitFor();
  await page.getByRole("button", { name: c.plus, exact: true }).click(); // global +0.25 s
  await sleep(1_200);
  assert.equal((await api("GET", "/api/preferences")).sync_offset_ms, 250, "± changed the global");
  await page.mouse.click(5, 790 * (size === "car" ? 1 : 0.5)); // a tap elsewhere closes it
  await page.locator(".timing-capsule.show").waitFor({ state: "detached" });

  await page.evaluate(() => { window.__frames = []; });
  await push(WHEEL, 30_000);
  const f2 = await frameOf(page, WHEEL, 30_000);
  await activeText(page, line(9)).waitFor();
  const t10b = await whenActive(page, line(10));
  near(t10b - f2.at, cue(10) - f2.np.progress_ms - song - 250, "back to the track: song + global");
  if (size === "car") assert.equal(parseOffset(await button.locator(".timing-value").textContent()), song + 250, "header: song + global");

  // ---- Clear for this song: back to the global alone.
  await button.click();
  await readout.getByText(c.thisSong).waitFor();
  await page.getByRole("button", { name: c.clear, exact: true }).click();
  await readout.getByText(c.allSongs).waitFor();
  assert.equal(parseOffset(await readout.locator(".timing-num").textContent()), 250);
  await sleep(1_200);
  assert.equal(await savedSongOffset(), 0, "cleared on the server");
  await page.evaluate(() => { window.__frames = []; });
  await push(WHEEL, 30_000); // + 0.25 → line 8 (29 s) now, line 9 in 2.75 s
  const f3 = await frameOf(page, WHEEL, 30_000);
  await activeText(page, line(8)).waitFor();
  const t9 = await whenActive(page, line(9));
  near(t9 - f3.at, cue(9) - f3.np.progress_ms - 250, "cleared: global only");

  // ---- Outside align mode a tap on a line does what it did: nothing to the timing.
  await tapLine(11);
  await sleep(1_000);
  await activeText(page, line(9)).waitFor({ timeout: 1_000 });
  assert.equal(await savedSongOffset(), 0, "a tap outside align mode sets nothing");

  // ---- Cancel leaves align mode without changing anything.
  await button.click();
  await page.getByRole("button", { name: c.align, exact: true }).click();
  await page.getByRole("button", { name: c.cancel, exact: true }).click();
  await page.getByText(c.hint).waitFor({ state: "detached" });
  await readout.getByText(c.allSongs).waitFor();

  // ---- A manual pick clears this reader's per-song timing (owner 2026-12-13). Align again
  // (a 50 ms-step value), then pick the 2 s-later version at once — the debounced save of
  // the align may still be pending or on its way.
  await page.locator(".timing-capsule.show").waitFor({ state: "detached" });
  await armTap(page);
  await button.click();
  await page.getByRole("button", { name: c.align, exact: true }).click();
  const n = Number((await page.locator(".lyrics-line.active .lyrics-line-text").textContent()).match(/\d+/)[0]);
  await tapLine(n + 2);
  await tapped(page);
  await readout.getByText(c.thisSong).waitFor();
  await page.getByRole("button", { name: c.wrong, exact: true }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByText("Lanterns On The Wheel", { exact: true }).first().click();
  await dialog.getByRole("button", { name: c.use, exact: true }).click();
  await dialog.waitFor({ state: "detached" });
  await sleep(1_500); // past any debounced save and its follow-up
  assert.equal(await savedSongOffset(), 0, "the pick cleared the per-song offset on the server");
  await button.click();
  await readout.getByText(c.allSongs).waitFor();
  assert.equal(parseOffset(await readout.locator(".timing-num").textContent()), 250, "capsule: the global only");
  if (size === "car") assert.equal(parseOffset(await button.locator(".timing-value").textContent()), 250, "header: the global only");
  await page.mouse.click(5, 790 * (size === "car" ? 1 : 0.5));
  await page.evaluate(() => { window.__frames = []; });
  await push(WHEEL, 30_000); // picked cues 3 + 4 (n − 1) s; + 0.25 → line 7 (27 s) now, line 8 (31 s) next
  const f4 = await frameOf(page, WHEEL, 30_000);
  await activeText(page, line(7)).waitFor();
  const t8 = await whenActive(page, line(8));
  near(t8 - f4.at, 31_000 - f4.np.progress_ms - 250, "after a pick: the picked lyrics, global only");
  await sleep(1_000);
  assert.equal(await savedSongOffset(), 0, "still cleared");
  // A correction is shared: put the original version back for the next flows.
  await page.getByRole("button", { name: c.wrong, exact: true }).click();
  await dialog.getByText(WHEEL, { exact: true }).first().click();
  await dialog.getByRole("button", { name: c.use, exact: true }).click();
  await dialog.waitFor({ state: "detached" });

  assert.deepEqual(errors, []);
  await api("PUT", "/api/preferences", { sync_offset_ms: 0 });
  await ctx.close();
  console.log(`${name}: ok`);
}

async function room(browsers) {
  console.log("room");
  const ctx = await browsers[0].newContext(VIEWPORTS.car);
  const { api, push } = await account(ctx, "en");
  await api("PUT", "/api/preferences", { sync_offset_ms: 500 });
  const host = await ctx.newPage();
  const errors = [];
  host.on("pageerror", (e) => errors.push(e.message));
  await host.goto(url("/"));
  await push(WHEEL, 10_000);
  await activeText(host, line(3)).waitFor(); // 10.5 s

  await host.getByRole("button", { name: "Open settings" }).click();
  await host.getByRole("dialog").getByRole("button", { name: "Share lyrics" }).click();
  const sheet = host.getByRole("dialog");
  await sheet.getByRole("button", { name: "Share lyrics" }).click();
  const code = (await sheet.getByText(/^[2-9A-Z]{3} [2-9A-Z]{3}$/).textContent()).replace(" ", "");
  await sheet.getByRole("button", { name: "Done" }).click();
  const guest = await (await browsers[1].newContext(VIEWPORTS.phone)).newPage();
  guest.on("pageerror", (e) => errors.push(e.message));
  await guest.goto(url(`/r/${code}`));
  await guest.locator(".lyrics-line.active").first().waitFor();
  // Sharing and joining took a few seconds, line 3 may be over: the same position again.
  await push(WHEEL, 10_000);
  await Promise.all([host, guest].map((page) => activeText(page, line(3)).waitFor()));

  // Align on the host: tap line 5 half a second after line 4 → song ≈ 17 − 13.5 − 0.5 = +3.0 s.
  const t4 = await whenActive(host, line(4));
  await host.getByRole("button", { name: "Lyrics timing", exact: true }).click();
  await host.getByRole("button", { name: "Align", exact: true }).click();
  await armTap(host);
  await sleep(Math.max(0, t4 + 500 - (await pageNow(host))));
  await host.locator(".lyrics-line", { has: host.getByText(line(5), { exact: true }) }).click();
  const tapAt = await tapped(host);
  await activeText(host, line(5)).waitFor({ timeout: 1_000 });
  // The guest picks it up once saved (0.6 s) and the room re-reads it (≤ 2 s).
  await activeText(guest, line(5)).waitFor({ timeout: 5_000 });
  const [h, g] = await Promise.all([whenActive(host, line(6)), whenActive(guest, line(6))]);
  near(h - tapAt, 4_000, "room host: line 6 after the tap");
  console.log(`  room: guest − host line change ${g - h} ms`);
  assert.ok(Math.abs(g - h) < 600, `guest off the host by ${g - h} ms`);

  // A different track and back: the guest follows the host's effective offset each time.
  await push(HARBOR, 1_000);
  await activeText(guest, "Blue lanterns wake").waitFor();
  const again = await push(WHEEL, 30_000); // host: 30 + 0.5 + ≈3 s → line 9; line 10 in ≈ 3.5 s
  const [h2, g2] = await Promise.all([whenActive(host, line(10)), whenActive(guest, line(10))]);
  console.log(`  room after a track change: host line 10 ${h2 - again} ms after the push`);
  console.log(`  room after a track change: guest − host line change ${g2 - h2} ms`);
  assert.ok(Math.abs(g2 - h2) < 600, `guest off the host by ${g2 - h2} ms after the track came back`);
  assert.deepEqual(errors, []);
  await host.getByRole("button", { name: /^Sharing/ }).click();
  await host.getByRole("dialog").getByRole("button", { name: "Stop sharing" }).click();
  console.log("room: ok");
}

const browsers = [await chromium.launch(), await chromium.launch()];
try {
  for (const [lang, size] of [["en", "car"], ["zh", "car"], ["en", "phone"], ["zh", "phone"]]) {
    if (!only || only.includes(`${lang}-${size}`)) await flow(browsers[0], lang, size);
  }
  if (!only || only.includes("room")) await room(browsers);
} finally {
  await Promise.all(browsers.map((b) => b.close()));
}
