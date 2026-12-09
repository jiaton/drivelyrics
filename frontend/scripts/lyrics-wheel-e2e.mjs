// Mouse wheel and trackpad scrolling of the lyrics, every LyricsView mode, against a
// disposable real backend (DEV_LOGIN) whose providers point at
// backend/tests/fixtures/rooms_provider.py (a "wheel" search gets its two long songs)
// and the built frontend. See AGENTS.md, "Manual scroll" and "Testing".
//
// Env: BASE (required), SHOTS=dir (screenshots), ONLY=now,search,untimed,guest,drag,others
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { chromium } from "playwright";

const base = new URL(process.env.BASE);
assert.equal(base.protocol, "http:");
const url = (path) => new URL(path, base).href;
const SHOTS = process.env.SHOTS;
const ONLY = process.env.ONLY ? process.env.ONLY.split(",") : null;
const run = (name) => !ONLY || ONLY.includes(name);
const desktop = { viewport: { width: 1180, height: 800 }, locale: "en-US" };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const LINE = (n) => `Lantern line ${n}`; // cue (n-1)*4+1 s
const SNAP_MS = 5000;
const REST_MS = 150;
// Timers in a loaded NAS container run late by up to ~1 s; the bounds allow for it.

/** Per page: count LyricsView renders (React devtools hook, as rooms-lyrics-regression
 *  does), whether the last wheel event reaching window was defaultPrevented, and
 *  writes of the play-along anchor. */
function probe() {
  let previousProps;
  window.lyricRenders = 0;
  window.__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
    supportsFiber: true, renderers: new Map(), inject: () => 1,
    onCommitFiberRoot(_id, root) {
      const pending = [root.current];
      while (pending.length) {
        const fiber = pending.pop();
        if (fiber.child) pending.push(fiber.child);
        if (fiber.sibling) pending.push(fiber.sibling);
        const props = fiber.memoizedProps;
        if (typeof fiber.type !== "function" || !props?.lines || !props.translationLines || !("showJyutping" in props)) continue;
        if (previousProps !== props) window.lyricRenders++;
        previousProps = props;
        break;
      }
    },
  };
  window.wheelSeen = [];
  window.addEventListener("wheel", (e) => {
    window.wheelSeen.push({ prevented: e.defaultPrevented, ctrl: e.ctrlKey });
    window.lastWheelAt = performance.now();
    window.wheelTimes?.push(e.timeStamp);
  }, { passive: true });
  window.anchorWrites = 0;
  const setItem = Storage.prototype.setItem;
  Storage.prototype.setItem = function (key, value) {
    if (key === "playalong") window.anchorWrites++;
    return setItem.call(this, key, value);
  };
}

async function newPage(browser, options = desktop) {
  const context = await browser.newContext({ ...options });
  await context.addInitScript(probe);
  const page = await context.newPage();
  page.errors = [];
  page.on("pageerror", (e) => page.errors.push(e.message));
  return page;
}

async function shot(page, name) {
  if (!SHOTS) return;
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: `${SHOTS}/${name}.png`, animations: "disabled" });
}

const offset = (page) => page.evaluate(() => {
  const t = getComputedStyle(document.querySelector(".lyrics-track")).transform;
  return t && t !== "none" ? new DOMMatrixReadOnly(t).m42 : 0;
});
const active = (page) => page.evaluate(() => document.querySelector(".lyrics-line.active .lyrics-line-text")?.textContent ?? null);
/** After a push at 30 s: on line 8, or a later one if the loaded machine was slow to show it. */
const playing = (page) => page.waitForFunction(() => {
  const n = Number(document.querySelector(".lyrics-line.active .lyrics-line-text")?.textContent?.split(" ").at(-1));
  return n >= 8 && n <= 10;
}, null, { timeout: 30_000 });
const activeIs = (page, text, timeout = 20_000) =>
  page.locator(".lyrics-line.active .lyrics-line-text").getByText(text, { exact: true }).waitFor({ timeout });

/** The track's scroll limits as LyricsView computes them. */
const bounds = (page) => page.evaluate(() => {
  const viewport = document.querySelector(".lyrics-viewport");
  const lines = [...document.querySelectorAll(".lyrics-line")];
  const edge = viewport.classList.contains("static") ? viewport.clientHeight * 0.25 : 0;
  const centre = (el) => el.offsetTop + el.clientHeight / 2;
  return { max: -edge - centre(lines[0]), min: edge - centre(lines.at(-1)), height: viewport.clientHeight };
});

/** Run a wheel pattern; how many rests it contained (gaps ≥ REST_MS between events: a
 *  loaded machine sometimes stalls Playwright's event delivery that long). */
async function rests(page, pattern) {
  await page.evaluate(() => { window.wheelTimes = []; });
  await pattern();
  const times = await page.evaluate(() => window.wheelTimes);
  const gaps = times.slice(1).map((t, i) => t - times[i]).filter((gap) => gap >= REST_MS);
  if (gaps.length) console.log(`  (event delivery stalled ${gaps.map(Math.round).join(", ")} ms: ${gaps.length + 1} rests)`);
  return gaps.length + 1;
}

/** The line at the viewport's centre: where a scroll came to rest. */
const centredLine = (page) => page.evaluate(() => {
  const vp = document.querySelector(".lyrics-viewport").getBoundingClientRect();
  const mid = vp.top + vp.height / 2;
  return [...document.querySelectorAll(".lyrics-line")]
    .map((el) => ({ el, d: Math.abs(el.getBoundingClientRect().top + el.clientHeight / 2 - mid) }))
    .sort((a, b) => a.d - b.d)[0].el.querySelector(".lyrics-line-text").textContent;
});

/** Nothing but the lyrics moved: the window and every element are unscrolled. */
async function pageStill(page, label) {
  const scrolled = await page.evaluate(() => [
    ...(window.scrollY ? [`window ${window.scrollY}`] : []),
    ...[...document.querySelectorAll("*")].filter((el) => el.scrollTop > 0).map((el) => `${el.tagName}.${el.className} ${el.scrollTop}`),
  ]);
  assert.deepEqual(scrolled, [], `${label}: the page scrolled`);
}

async function hoverLyrics(page) {
  const box = await page.locator(".lyrics-viewport").boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
}

/** A mouse: a few notches of ±120 px, ~80 ms apart. */
async function mouseWheel(page, notches, delta = 120) {
  for (let i = 0; i < Math.abs(notches); i++) {
    await page.mouse.wheel(0, Math.sign(notches) * delta);
    await sleep(80);
  }
}

/** A trackpad: small deltas every ~16 ms, then an inertial tail of shrinking ones. */
async function trackpad(page, direction, events = 40) {
  for (let i = 0; i < events; i++) {
    await page.mouse.wheel(0, direction * (2 + (i % 9)));
    await sleep(16);
  }
  for (let d = 10; d >= 1; d -= 0.5) {
    await page.mouse.wheel(0, direction * d);
    await sleep(16);
  }
}

const near = (a, b, tolerance, label) => assert.ok(Math.abs(a - b) <= tolerance, `${label}: ${a} vs ${b}`);

/** ms from the last wheel event until the track's offset leaves `from` (the snap-back starting). */
const untilMoves = (page, from, timeout = 10_000) => page.evaluate(({ from, timeout }) => new Promise((resolve, reject) => {
  const start = performance.now();
  const timer = setInterval(() => {
    const t = getComputedStyle(document.querySelector(".lyrics-track")).transform;
    const y = t && t !== "none" ? new DOMMatrixReadOnly(t).m42 : 0;
    if (Math.abs(y - from) > 1) { clearInterval(timer); resolve(performance.now() - window.lastWheelAt); }
    else if (performance.now() - start > timeout) { clearInterval(timer); reject(new Error(`offset stayed at ${from}`)); }
  }, 20);
}), { from, timeout });

/** Wheel past both ends: resisted, never a viewport past the end, springs back to the limit. */
async function checkLimits(page, label, pattern) {
  await hoverLyrics(page);
  await page.mouse.wheel(0, -1); // manual from here: the highlight (and so the layout) holds
  await sleep(400); // a line's font-size transition
  let b = await bounds(page);
  if (pattern === "trackpad") for (let i = 0; i < 14; i++) await trackpad(page, -1, 30); // way past the top
  else await mouseWheel(page, -40);
  const past = await offset(page);
  assert.ok(past > b.max && past < b.max + b.height, `${label}: top rubber-band ${past}, max ${b.max}`);
  await sleep(REST_MS + 400 + 700);
  near(await offset(page), (await bounds(page)).max, 1, `${label}: sprang back to the first line`);
  if (pattern === "trackpad") for (let i = 0; i < 14; i++) await trackpad(page, 1, 30);
  else await mouseWheel(page, 60);
  const below = await offset(page);
  b = await bounds(page);
  assert.ok(below < b.min && below > b.min - b.height, `${label}: bottom rubber-band ${below}, min ${b.min}`);
  await sleep(REST_MS + 400 + 700);
  near(await offset(page), (await bounds(page)).min, 1, `${label}: sprang back to the last line`);
  await pageStill(page, label);
}

/** ctrl+wheel and sideways wheel are the browser's: not prevented, lyrics don't move. */
async function checkLeftAlone(page, label) {
  await hoverLyrics(page);
  const before = await offset(page);
  await page.evaluate(() => { window.wheelSeen = []; });
  await page.keyboard.down("Control");
  await page.mouse.wheel(0, 120);
  await page.keyboard.up("Control");
  await page.mouse.wheel(120, 0);
  await sleep(50);
  near(await offset(page), before, 1, `${label}: ctrl/sideways wheel moved the lyrics`);
  await page.mouse.wheel(0, -120); // and one of ours, for contrast
  await sleep(50);
  const seen = await page.evaluate(() => window.wheelSeen);
  assert.equal(seen.length, 3, `${label}: wheel events seen ${JSON.stringify(seen)}`);
  assert.deepEqual(seen.map((s) => s.prevented), [false, false, true], `${label}: ctrl/sideways wheel swallowed`);
  assert.equal(seen[0].ctrl, true);
  assert.ok((await offset(page)) > before + 10, `${label}: the plain wheel didn't move the lyrics`);
  await sleep(REST_MS + 700);
}

// ---------------------------------------------------------------------------------

async function signIn(page, prefix) {
  const api = async (method, path, data, headers) => {
    const r = await page.context().request.fetch(url(path), { method, data, headers });
    assert.ok(r.ok(), `${method} ${path}: ${r.status()}`);
    return r.json();
  };
  await api("POST", "/api/auth/dev-login", { email: `${prefix}-${randomUUID()}@example.test` });
  await api("PUT", "/api/preferences", { sync_offset_ms: 0, show_translation: false });
  return api;
}

/** Now playing on the feed: the pushed song plays from `position_ms`. */
async function feedScreen(browser) {
  const page = await newPage(browser);
  const api = await signIn(page, "wheel-now");
  const { token } = await api("POST", "/api/feed/tokens", { name: "wheel e2e" });
  await api("PUT", "/api/now-playing/source", { source: "feed" });
  let lastPush = 0;
  const push = async (position_ms) => {
    await sleep(Math.max(0, lastPush + 700 - Date.now())); // the feed takes ≤ 2 pushes a second
    lastPush = Date.now();
    return pushNow(position_ms);
  };
  const pushNow = (position_ms) => api("POST", "/api/feed/v1/now-playing",
    { playing: true, title: "Wheel Of Lanterns", artist: "Paper Boats", duration_ms: 120_000, position_ms },
    { Authorization: `Bearer ${token}` });
  await page.goto(url("/"));
  // Pushes before the screen's stream is open reach nobody: wait for a watching screen.
  for (let i = 0; !(await push(30_000)).watching; i++) {
    assert.ok(i < 60, "the lyrics screen never opened its stream");
    await sleep(500);
  }
  await playing(page); // line 8 (29 s) for 0.0–3 s, then line 9
  return { page, api, push };
}

async function nowPlaying(browser) {
  const { page, push } = await feedScreen(browser);
  for (const pattern of ["mouse", "trackpad"]) {
    await push(30_000);
    await playing(page);
    const renders = await page.evaluate(() => window.lyricRenders);
    await hoverLyrics(page);
    await page.mouse.wheel(0, 120); // the gesture's first event freezes the highlight
    const frozen = await active(page);
    const first = await offset(page);
    if (pattern === "mouse") await mouseWheel(page, 2);
    else await trackpad(page, 1);
    const moved = await offset(page);
    if (pattern === "mouse") near(moved, first - 240, 1, "mouse: each notch = 120 px, applied at once");
    else assert.ok(moved < first - 150, `trackpad: lyrics moved ${moved - first}`);
    await pageStill(page, `now ${pattern}`);
    await shot(page, `now-${pattern}-scrolled`);
    // Highlight frozen while the clock moves on (a line every 4 s).
    await sleep(4_000);
    assert.equal(await active(page), frozen, `${pattern}: highlight should stay frozen`);
    near(await offset(page), moved, 1, `${pattern}: view stays put while resting`);
    assert.equal(await page.evaluate(() => window.lyricRenders) - renders, 0, `${pattern}: LyricsView re-rendered while scrolling`);
    // Snap-back ~5 s after the rest (150 ms after the last event).
    const after = await untilMoves(page, moved);
    console.log(`now ${pattern}: snap-back ${Math.round(after)} ms after the last wheel event`);
    assert.ok(after > SNAP_MS && after < SNAP_MS + REST_MS + 1500, `${pattern}: snap-back after ${after} ms`);
    // ≥ 5 s later the clock is on another line, and the highlight follows it again.
    await page.waitForFunction((t) => document.querySelector(".lyrics-line.active .lyrics-line-text")?.textContent !== t, frozen);
  }

  // A new wheel event restarts the 5 s.
  await push(30_000);
  await playing(page);
  await sleep(500);
  await hoverLyrics(page);
  await mouseWheel(page, 2);
  await sleep(3_000);
  await mouseWheel(page, 1);
  const last = await offset(page);
  const restarted = await untilMoves(page, last);
  assert.ok(restarted > SNAP_MS, `a new wheel event should restart the snap-back: ${restarted}`);

  await checkLimits(page, "now mouse", "mouse");
  await checkLimits(page, "now trackpad", "trackpad");
  await checkLeftAlone(page, "now");
  assert.deepEqual(page.errors, []);
  console.log("now playing: ok");
  return page;
}

/** Drag and wheel hand over to each other both ways. */
async function dragAndWheel(browser) {
  const { page, push } = await feedScreen(browser);
  const box = await page.locator(".lyrics-viewport").boundingBox();
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  // Wheel, then a drag before it rests.
  await page.mouse.move(cx, cy);
  await page.mouse.wheel(0, 120);
  const frozen = await active(page);
  const start = await offset(page);
  await mouseWheel(page, 2);
  const wheeled = await offset(page);
  near(wheeled, start - 240, 1, "wheel before drag");
  await page.mouse.down();
  for (let y = 0; y <= 100; y += 10) await page.mouse.move(cx, cy + y, { steps: 1 });
  await sleep(200); // stop before lifting: no fling
  await page.mouse.up();
  near(await offset(page), wheeled + 100, 2, "drag after wheel moves 1:1");
  // The wheel right after a drag.
  const dragged = await offset(page);
  await mouseWheel(page, 1);
  near(await offset(page), dragged - 120, 1, "wheel after drag");
  // Still manual: snaps back 5 s after the wheel's rest.
  assert.equal(await active(page), frozen);
  const back = await untilMoves(page, await offset(page));
  assert.ok(back > SNAP_MS - 300, `drag+wheel snap-back after ${back}`);
  // A touch drag still works on a phone (pointer events, unchanged).
  const phone = await newPage(browser, { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, locale: "en-US" });
  await phone.context().addCookies(await page.context().cookies());
  await phone.goto(url("/"));
  await push(30_000);
  await playing(phone);
  await sleep(500);
  const before = await offset(phone);
  const pb = await phone.locator(".lyrics-viewport").boundingBox();
  const client = await phone.context().newCDPSession(phone);
  const touch = (type, y) => client.send("Input.dispatchTouchEvent", {
    type, touchPoints: type === "touchEnd" ? [] : [{ x: pb.x + pb.width / 2, y: pb.y + pb.height / 2 + y }],
  });
  await touch("touchStart", 0);
  for (let y = 10; y <= 120; y += 10) await touch("touchMove", -y);
  await sleep(200);
  await touch("touchEnd", 0);
  near(await offset(phone), before - 120, 3, "touch drag");
  assert.deepEqual([...page.errors, ...phone.errors], []);
  await phone.context().close();
  await page.context().close();
  console.log("drag ↔ wheel: ok");
}

async function search(browser) {
  const page = await newPage(browser);
  await signIn(page, "wheel-search");
  await page.goto(url(`/search?${new URLSearchParams({ q: "wheel", song: "netease:303" })}`));
  await page.locator(".lyrics-viewport.static").waitFor();
  await page.locator(".lyrics-line-text").first().waitFor();
  await sleep(300);
  const stop = page.getByRole("button", { name: "Stop following" });
  assert.equal(await active(page), null);
  // Static: a trackpad scroll; nothing re-anchors while it moves, once at rest.
  const start = await offset(page);
  await hoverLyrics(page);
  const staticRests = await rests(page, () => trackpad(page, 1, 60));
  assert.ok((await offset(page)) < start - 200, "static: lyrics moved");
  await pageStill(page, "search static");
  const centred = await centredLine(page);
  await stop.waitFor();
  await sleep(500);
  assert.equal(await page.evaluate(() => window.anchorWrites), staticRests, "static: one re-anchor per rest");
  assert.equal(await active(page), centred, "static: following from the line at the centre");
  await shot(page, "search-static-anchored");
  // Play-along: mouse notches freeze the highlight, re-anchor once at rest.
  const following = await active(page);
  await hoverLyrics(page);
  const before = await page.evaluate(() => window.anchorWrites);
  const notchRests = await rests(page, async () => {
    await page.mouse.wheel(0, 120);
    assert.equal(await active(page), following, "play-along: highlight frozen while wheeling");
    await mouseWheel(page, 2);
  });
  const resting = await centredLine(page);
  assert.notEqual(resting, following);
  await sleep(REST_MS + 400);
  assert.equal(await page.evaluate(() => window.anchorWrites), before + notchRests, "play-along: one re-anchor at rest");
  assert.equal(await active(page), resting, "play-along: re-anchored on the line at rest");
  await pageStill(page, "search play-along");
  await shot(page, "search-playalong-reanchored");
  // A trackpad in play-along: still once.
  const writes3 = await page.evaluate(() => window.anchorWrites);
  const padRests = await rests(page, () => trackpad(page, -1, 30));
  await sleep(REST_MS + 400);
  assert.equal(await page.evaluate(() => window.anchorWrites), writes3 + padRests, "play-along trackpad: one re-anchor per rest");
  await stop.click();
  await page.locator(".lyrics-viewport.static").waitFor();
  await checkLeftAlone(page, "search static"); // (its plain wheel re-anchors again, like a drag)
  // Wheeled past the top: springs back (static: first line a quarter down) and the
  // play-along starts from the line then at the centre, as after a drag there.
  await stop.click();
  await page.locator(".lyrics-viewport.static").waitFor();
  const writes = await page.evaluate(() => window.anchorWrites);
  const { max } = await bounds(page);
  const expected = await page.evaluate((max) => [...document.querySelectorAll(".lyrics-line")]
    .map((el) => ({ text: el.querySelector(".lyrics-line-text").textContent, d: Math.abs(-max - (el.offsetTop + el.clientHeight / 2)) }))
    .sort((a, b) => a.d - b.d)[0].text, max);
  await hoverLyrics(page);
  const topRests = await rests(page, () => mouseWheel(page, -40));
  await activeIs(page, expected);
  await shot(page, "search-past-top");
  assert.equal(await page.evaluate(() => window.anchorWrites), writes + topRests, "past the top: one re-anchor per rest");
  await pageStill(page, "search past the top");
  assert.deepEqual(page.errors, []);
  await page.context().close();
  console.log("search: ok");
}

async function untimed(browser) {
  const page = await newPage(browser);
  await signIn(page, "wheel-untimed");
  await page.goto(url(`/search?${new URLSearchParams({ q: "wheel", song: "netease:404" })}`));
  await page.locator(".lyrics-viewport.static").waitFor();
  await page.getByText("No timing — scroll by hand").first().waitFor();
  await sleep(300);
  const start = await offset(page);
  await hoverLyrics(page);
  await mouseWheel(page, 4);
  const moved = await offset(page);
  near(moved, start - 480, 1, "untimed: 4 notches");
  await sleep(SNAP_MS + 1000);
  near(await offset(page), moved, 1, "untimed: static stays where it was left");
  assert.equal(await active(page), null);
  assert.equal(await page.evaluate(() => window.anchorWrites), 0);
  await pageStill(page, "untimed");
  await shot(page, "untimed-scrolled");
  await checkLimits(page, "untimed trackpad", "trackpad");
  await checkLeftAlone(page, "untimed");
  assert.deepEqual(page.errors, []);
  await page.context().close();
  console.log("untimed: ok");
}

async function guest(browser) {
  const { page: host, push } = await feedScreen(browser);
  await host.getByRole("button", { name: "Open settings" }).click();
  await host.getByRole("dialog").getByRole("button", { name: "Start room" }).click();
  const sheet = host.getByRole("dialog");
  await sheet.getByRole("button", { name: "Start room" }).click();
  const code = (await sheet.getByText(/^[2-9A-Z]{3} [2-9A-Z]{3}$/).textContent()).replace(" ", "");
  await sheet.getByRole("button", { name: "Done" }).click();
  const page = await newPage(browser);
  await page.goto(url(`/r/${code}`));
  await push(30_000);
  await playing(page);
  await sleep(500);
  for (const pattern of ["mouse", "trackpad"]) {
    await push(30_000);
    await playing(page);
    await hoverLyrics(page);
    await page.mouse.wheel(0, 120);
    const frozen = await active(page);
    const first = await offset(page);
    if (pattern === "mouse") await mouseWheel(page, 2);
    else await trackpad(page, 1);
    const moved = await offset(page);
    assert.ok(moved < first - 150, `guest ${pattern}: moved ${moved - first}`);
    await pageStill(page, `guest ${pattern}`);
    await sleep(4_000);
    assert.equal(await active(page), frozen, `guest ${pattern}: highlight frozen`);
    const after = await untilMoves(page, moved);
    console.log(`guest ${pattern}: snap-back ${Math.round(after)} ms after the last wheel event`);
    assert.ok(after > SNAP_MS && after < SNAP_MS + REST_MS + 1500, `guest ${pattern}: snap-back after ${after}`);
    await page.waitForFunction((t) => document.querySelector(".lyrics-line.active .lyrics-line-text")?.textContent !== t, frozen);
  }
  await shot(page, "guest-after-snapback");
  await checkLimits(page, "guest mouse", "mouse");
  await checkLeftAlone(page, "guest");
  // The guest's own panels: wheel over them leaves the lyrics alone.
  for (const [name, dialog] of [["Lyrics timing", "Lyrics timing"], ["Display settings", "Display"]]) {
    await page.getByRole("button", { name }).click();
    const panel = page.getByRole("dialog", { name: dialog });
    await panel.waitFor();
    const before = await offset(page);
    const box = await panel.boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.evaluate(() => { window.wheelSeen = []; });
    await page.mouse.wheel(0, 120);
    await sleep(100);
    near(await offset(page), before, 1, `guest ${name} panel: lyrics moved under it`);
    await shot(page, `guest-panel-${name.split(" ")[0].toLowerCase()}`);
    await page.keyboard.press("Escape");
  }
  assert.deepEqual([...page.errors, ...host.errors], []);
  await page.context().close();
  await host.context().close();
  console.log("room guest: ok");
}

/** Every other screen scrolls natively with the wheel where it overflows. */
async function others(browser) {
  const short = { viewport: { width: 1180, height: 420 }, locale: "en-US" };
  const results = [];
  const scrollsNatively = async (page, name, locator) => {
    const target = locator ?? page.locator("body");
    await target.first().waitFor();
    const box = await target.first().boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + Math.min(box.height / 2, 200));
    const read = () => page.evaluate(() => [window.scrollY, ...[...document.querySelectorAll("*")].map((el) => el.scrollTop)].reduce((a, b) => a + b, 0));
    const overflows = await page.evaluate(([x, y]) => {
      for (let el = document.elementFromPoint(x, y); el; el = el.parentElement) {
        const { overflowY } = getComputedStyle(el);
        if (el.scrollHeight > el.clientHeight + 1 && (["auto", "scroll"].includes(overflowY) || el === document.documentElement)) return true;
      }
      return false;
    }, [box.x + box.width / 2, box.y + Math.min(box.height / 2, 200)]);
    const before = await read();
    await page.mouse.wheel(0, 240);
    await sleep(300);
    const after = await read();
    results.push(`${name}: ${overflows ? (after > before ? "scrolled" : "DID NOT SCROLL") : "fits, nothing to scroll"}`);
    if (overflows) assert.ok(after > before, `${name} overflows but didn't scroll with the wheel`);
    await shot(page, `others-${name}`);
  };

  const anon = await newPage(browser, short);
  await anon.goto(url("/"));
  await anon.getByRole("link", { name: "Join a room" }).waitFor();
  await scrollsNatively(anon, "landing");
  await anon.goto(url("/privacy"));
  await anon.getByRole("heading").first().waitFor();
  await scrollsNatively(anon, "privacy");
  await anon.context().close();

  const { page, push } = await feedScreen(browser);
  await page.setViewportSize(short.viewport);
  await page.getByRole("button", { name: "Open settings" }).click();
  await scrollsNatively(page, "settings", page.getByRole("dialog"));
  await page.keyboard.press("Escape");
  await page.getByRole("dialog").waitFor({ state: "hidden" });
  await page.getByRole("button", { name: "Wrong lyrics?" }).click();
  const picker = page.getByRole("dialog");
  await picker.getByText("Plain Wheel Song").first().waitFor();
  await page.setViewportSize({ width: 1180, height: 240 }); // two candidates overflow only this short
  await scrollsNatively(page, "picker", picker);
  await page.setViewportSize(short.viewport);
  await picker.getByText("Plain Wheel Song").first().click(); // its lyrics, in the picker's preview
  await scrollsNatively(page, "picker-preview", picker.getByText("Plain line 3", { exact: true }));
  await page.keyboard.press("Escape");
  await page.goto(url("/search?q=wheel"));
  await page.getByText("Plain Wheel Song").first().waitFor();
  await scrollsNatively(page, "search-results", page.getByText("Plain Wheel Song"));
  await page.getByRole("button", { name: "Preview lyrics" }).last().click(); // one row at a time
  await page.getByText("Plain line 1", { exact: true }).waitFor();
  await page.setViewportSize({ width: 1180, height: 240 });
  await scrollsNatively(page, "search-results-previews", page.getByText("Plain Wheel Song"));
  await page.setViewportSize(short.viewport);
  await page.goto(url("/feed"));
  await page.getByRole("heading").first().waitFor();
  await scrollsNatively(page, "feed");
  void push;
  assert.deepEqual(page.errors, []);
  await page.context().close();
  console.log(results.join("\n"));
}

const browser = await chromium.launch();
try {
  if (run("now")) await (await nowPlaying(browser)).context().close();
  if (run("drag")) await dragAndWheel(browser);
  if (run("search")) await search(browser);
  if (run("untimed")) await untimed(browser);
  if (run("guest")) await guest(browser);
  if (run("others")) await others(browser);
  console.log("lyrics wheel: all ok");
} finally {
  await browser.close();
}
