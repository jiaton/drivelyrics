// Rooms: "Take over here" between two screens of the same account, and the width of the
// sharing controls in the headers. Same setup as rooms-e2e.mjs (disposable backend with
// DEV_LOGIN, lyrics from backend/tests/fixtures/rooms_provider.py, the built frontend);
// see AGENTS.md, "Rooms browser and release checks".
//
// Env: BASE (required), SHOTS=dir, ONLY=comma list of flow names:
//   takeover: en-car, zh-car, en-phone, zh-phone — screen A hosts a Search line with a
//     guest; screen B (same account, its own session) taps "Take over here": B controls
//     at once and its line reaches the guest; A turns observer within ~3 s, never flips
//     back by itself (sampled every 50 ms), shows no error, and its own taps no longer
//     reach the guest; then A takes it back by a tap and B turns observer.
//   headers: hdr-car, hdr-phone, hdr-small (each EN + ZH) — a Cantonese song with a
//     translation in Search (Translation + Jyutping chips + "Share lyrics"), then the
//     "Sharing · N" button there, the lyrics screen's pill (feed) and Listen's button:
//     none of them wraps or is cut off, and nothing scrolls sideways.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { chromium } from "playwright";

const base = new URL(process.env.BASE);
assert.equal(base.protocol, "http:");
const url = (path) => new URL(path, base).href;
const SHOTS = process.env.SHOTS;
const ONLY = process.env.ONLY ? process.env.ONLY.split(",") : null;
const devices = {
  car: { viewport: { width: 1180, height: 800 } },
  phone: { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 3 },
  small: { viewport: { width: 320, height: 640 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 },
};
const HARBOR = ["Blue lanterns wake", "Paper boats are turning", "Light across the bay", "The harbor stays awake"];
const FERRY = ["The evening ferry leaves", "Lanterns mark the shore", "We count the lights together", "One more boat returns"];
const CANTO = ["佢嘅燈籠仲未熄", "我哋行咗好遠", "冇人知海港幾深", "燈光照返屋企"];

const T = {
  en: {
    share: "Share lyrics", stop: "Stop following", done: "Done", takeOver: "Take over here",
    stopSharing: "Stop sharing", elsewhere: "Another tab or device is sharing.", observerNoCode: "Take over to create a new share code", error: "Couldn’t update sharing. Try again.",
    pill: (n) => `Sharing · ${n}`, alias: /^Name to share/, translation: "Translation", jyutping: "Jyutping",
    listen: "Listen",
  },
  zh: {
    share: "共享歌词", stop: /^(停止跟随|停止同步)$/, done: "完成", takeOver: "在这里接管",
    stopSharing: "结束共享", elsewhere: "另一个标签页或设备正在共享。", observerNoCode: "接管后可生成新共享码", error: "无法更新共享，请重试。",
    pill: (n) => `共享中 · ${n}`, alias: /^分享名称/, translation: "翻译", jyutping: "粤拼",
    listen: "开始识别",
  },
};

async function ok(response) {
  assert.ok(response.ok(), `${new URL(response.url()).pathname} returned ${response.status()}`);
  return response.json();
}

async function shot(page, name) {
  if (!SHOTS) return;
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: `${SHOTS}/${name}.png`, animations: "disabled" });
}

async function fits(page, label) {
  await page.evaluate(() => document.fonts.ready);
  const width = page.viewportSize().width;
  const m = await page.evaluate(() => ({
    document: document.documentElement.scrollWidth,
    scrollers: [...document.querySelectorAll("*")].filter((el) => {
      const { overflowX } = getComputedStyle(el);
      return el.clientWidth > 0 && el.scrollWidth > el.clientWidth + 1 && ["auto", "scroll"].includes(overflowX);
    }).map((el) => `${el.tagName}.${el.className}`),
  }));
  assert.ok(m.document <= width && m.scrollers.length === 0, `${label} overflows: ${JSON.stringify(m)}`);
}

/** The control's label is on one line, nothing in it is clipped, and it is inside the viewport. */
async function oneLine(locator, label) {
  await locator.waitFor();
  const m = await locator.evaluate((el) => {
    const range = document.createRange();
    range.selectNodeContents(el);
    const tops = new Set([...range.getClientRects()].filter((r) => r.width > 0 && r.height > 0).map((r) => Math.round(r.top + r.height / 2)));
    const clipped = [el, ...el.querySelectorAll("*")].filter((node) => {
      const style = getComputedStyle(node);
      return node.scrollWidth > node.clientWidth + 1 && (style.overflow !== "visible" || style.textOverflow === "ellipsis");
    }).map((node) => node.className);
    const box = el.getBoundingClientRect();
    return { lines: tops.size, clipped, left: box.left, right: box.right, width: window.innerWidth, text: el.textContent };
  });
  assert.ok(m.lines === 1 && m.clipped.length === 0 && m.left >= 0 && m.right <= m.width, `${label} wraps or is cut off: ${JSON.stringify(m)}`);
  return m;
}

const active = (page) => page.locator(".lyrics-line.active .lyrics-line-text");
async function activeIs(page, text, timeout = 15_000) {
  await active(page).filter({ hasText: new RegExp(`^${text}$`) }).waitFor({ timeout });
}

async function lock(page, text, stop) {
  await page.locator(".lyrics-line-text").getByText(text, { exact: true }).click();
  await page.getByRole("button", { name: stop }).waitFor();
}

/** Samples which state the open sheet shows every 50 ms: holder, observer or other. */
async function record(page, t) {
  await page.evaluate(({ take, stop, error }) => {
    window.__roomStates = [];
    window.__roomErrors = 0;
    let last = null;
    window.__roomTimer = setInterval(() => {
      const labels = [...document.querySelectorAll("[role=dialog] button")].map((b) => b.textContent.trim());
      const state = labels.includes(take) ? "observer" : labels.includes(stop) ? "holder" : "other";
      if ([...document.querySelectorAll("[role=alert]")].some((el) => el.textContent.includes(error))) window.__roomErrors++;
      if (state !== last) window.__roomStates.push({ state, at: Date.now() });
      last = state;
    }, 50);
  }, { take: t.takeOver, stop: t.stopSharing, error: t.error });
}
const states = (page) => page.evaluate(() => ({ states: window.__roomStates, errors: window.__roomErrors }));

async function takeover({ name, lang, device, browsers }) {
  const t = T[lang];
  const locale = lang === "zh" ? "zh-CN" : "en-US";
  const options = { ...devices[device], locale, reducedMotion: "reduce" };
  const [aCtx, bCtx, guestCtx] = await Promise.all([
    browsers[0].newContext(options), browsers[1].newContext(options), browsers[2].newContext({ ...devices.phone, locale }),
  ]);
  const errors = [];
  const [a, b, guest] = await Promise.all([aCtx, bCtx, guestCtx].map((c) => c.newPage()));
  for (const p of [a, b, guest]) p.on("pageerror", (e) => errors.push(e.message));
  const tag = `${device}-${lang}`;
  try {
    const email = `takeover-${randomUUID()}@example.test`;
    for (const ctx of [aCtx, bCtx]) await ok(await ctx.request.post(url("/api/auth/dev-login"), { data: { email } }));
    await ok(await aCtx.request.put(url("/api/preferences"), { data: { sync_offset_ms: 0, show_translation: false } }));

    // A hosts a Search line; a guest follows it.
    await a.goto(url(`/search?${new URLSearchParams({ q: "Harbor Lanterns", song: "netease:101" })}`));
    await lock(a, HARBOR[2], t.stop);
    await a.getByRole("button", { name: t.share, exact: true }).click();
    const aSheet = a.getByRole("dialog");
    await aSheet.getByRole("textbox", { name: t.alias }).fill("Mika");
    await aSheet.getByRole("button", { name: t.share, exact: true }).click();
    const code = (await aSheet.getByText(/^[2-9A-Z]{3} [2-9A-Z]{3}$/).textContent()).replace(" ", "");
    await guest.goto(url(`/r/${code}`));
    await activeIs(guest, HARBOR[2]);
    await a.getByRole("button", { name: t.pill(1) }).waitFor(); // the sheet stays open on A

    // B: the same account elsewhere, on another song. It sees the room as an observer.
    await b.goto(url(`/search?${new URLSearchParams({ q: "Harbor Lanterns", song: "netease:202" })}`));
    await lock(b, FERRY[2], t.stop);
    await b.getByRole("button", { name: t.pill(1) }).click();
    const bSheet = b.getByRole("dialog");
    await bSheet.getByText(t.elsewhere).waitFor();
    await bSheet.getByText(t.observerNoCode, { exact: true }).waitFor(); // B has no code saved
    const takeB = bSheet.getByRole("button", { name: t.takeOver });
    await oneLine(takeB, `${name} B take over`);
    await fits(b, `${name} B observer`);
    await shot(b, `observer-${tag}`);
    // Nothing B shows reaches the guest while it only observes.
    await a.waitForTimeout(1_500);
    await activeIs(guest, HARBOR[2], 1_000);

    // B takes over by a tap: in control at once, and its line reaches the guest.
    await record(a, t);
    const tapped = Date.now();
    await takeB.click();
    await bSheet.getByRole("button", { name: t.stopSharing }).waitFor({ timeout: 5_000 });
    const bControls = Date.now() - tapped;
    await activeIs(guest, FERRY[2], 10_000);
    const guestFollows = Date.now() - tapped;
    await fits(b, `${name} B after takeover`);
    await shot(b, `after-takeover-${tag}`);

    // A turns observer from its status poll, within ~3 s, quietly.
    await aSheet.getByRole("button", { name: t.takeOver }).waitFor({ timeout: 5_000 });
    const aObserves = Date.now() - tapped;
    await aSheet.getByText(t.elsewhere).waitFor();
    await fits(a, `${name} A lost control`);
    await shot(a, `lost-control-${tag}`);

    // B's next lock reaches the guest; A's own taps don't, and A stays an observer.
    await bSheet.getByRole("button", { name: t.done }).click();
    await b.locator(".lyrics-line-text").getByText(FERRY[0], { exact: true }).click();
    await activeIs(guest, FERRY[0], 10_000);
    await aSheet.getByRole("button", { name: t.done }).click();
    await a.locator(".lyrics-line-text").getByText(HARBOR[0], { exact: true }).click();
    await a.waitForTimeout(8_000); // past two of A's polls and a publish attempt
    await activeIs(guest, FERRY[0], 1_000);
    await a.getByRole("button", { name: t.pill(1) }).click();
    await aSheet.getByRole("button", { name: t.takeOver }).waitFor();
    const seen = await states(a);
    const first = seen.states.findIndex((s) => s.state === "observer");
    assert.ok(first >= 0, `${name}: A never showed the observer state ${JSON.stringify(seen)}`);
    assert.ok(!seen.states.slice(first).some((s) => s.state === "holder"), `${name}: A flipped back ${JSON.stringify(seen)}`);
    assert.equal(seen.errors, 0, `${name}: A showed an error`);

    // A takes it back by a tap; the guest gets A's line, B turns observer.
    await aSheet.getByRole("button", { name: t.takeOver }).click();
    await aSheet.getByRole("button", { name: t.stopSharing }).waitFor({ timeout: 5_000 });
    await activeIs(guest, HARBOR[0], 10_000);
    const backAt = Date.now();
    await b.getByRole("button", { name: t.pill(1) }).click();
    await bSheet.getByRole("button", { name: t.takeOver }).waitFor({ timeout: 5_000 });
    const bObserves = Date.now() - backAt;
    await shot(a, `took-back-${tag}`);

    // End: A stops sharing.
    await aSheet.getByRole("button", { name: t.stopSharing }).click();
    await aSheet.getByRole("button", { name: t.stopSharing }).click();
    await aSheet.waitFor({ state: "hidden" });
    console.log(name, "ms after the tap:", { bControls, guestFollows, aObserves, bObservesAfterTakeBack: bObserves });
    assert.ok(aObserves <= 4_500, `${name}: A noticed after ${aObserves} ms`);
    assert.deepEqual(errors, []);
  } finally {
    await Promise.all([aCtx, bCtx, guestCtx].map((c) => c.close()));
  }
}

async function headers({ name, device, browsers }) {
  for (const lang of ["en", "zh"]) {
    const t = T[lang];
    const ctx = await browsers[0].newContext({ ...devices[device], locale: lang === "zh" ? "zh-CN" : "en-US", reducedMotion: "reduce" });
    const p = await ctx.newPage();
    const errors = [];
    p.on("pageerror", (e) => errors.push(e.message));
    const tag = `${device}-${lang}`;
    try {
      await ok(await ctx.request.post(url("/api/auth/dev-login"), { data: { email: `headers-${randomUUID()}@example.test` } }));
      await ok(await ctx.request.put(url("/api/preferences"), { data: { show_translation: true, show_jyutping: true } }));

      // Search: a Cantonese song with a translation — both chips, then following adds "Share lyrics".
      await p.goto(url(`/search?${new URLSearchParams({ q: "cantonese harbour", song: "netease:505" })}`));
      await p.locator(".lyrics-line-text").getByText(CANTO[0], { exact: true }).waitFor();
      const chips = [t.translation, t.jyutping].map((label) => p.getByRole("button", { name: label, exact: true }));
      for (const chip of chips) await oneLine(chip, `${name} ${lang} chip`);
      await lock(p, CANTO[2], t.stop);
      const share = p.getByRole("button", { name: t.share, exact: true });
      await oneLine(share, `${name} ${lang} share button`);
      for (const chip of chips) await oneLine(chip, `${name} ${lang} chip`);
      await fits(p, `${name} ${lang} search header`);
      await shot(p, `search-header-${tag}`);

      // Start sharing: the same place shows "Sharing · 0".
      await share.click();
      const sheet = p.getByRole("dialog");
      await sheet.getByRole("button", { name: t.share, exact: true }).click();
      await sheet.getByText(/^[2-9A-Z]{3} [2-9A-Z]{3}$/).waitFor();
      await fits(p, `${name} ${lang} invite sheet`);
      await shot(p, `invite-sheet-${tag}`);
      await sheet.getByRole("button", { name: t.done }).click();
      await oneLine(p.getByRole("button", { name: t.pill(0) }), `${name} ${lang} search sharing button`);
      for (const chip of chips) await oneLine(chip, `${name} ${lang} chip`);
      await fits(p, `${name} ${lang} search sharing`);
      await shot(p, `search-sharing-${tag}`);

      // Lyrics screen (feed): the pill.
      const { token } = await ok(await ctx.request.post(url("/api/feed/tokens"), { data: { name: "takeover-e2e" } }));
      await ok(await ctx.request.put(url("/api/now-playing/source"), { data: { source: "feed" } }));
      const stream = p.waitForResponse(url("/api/now-playing/stream"));
      await p.goto(url("/"));
      await stream;
      await ok(await ctx.request.post(url("/api/feed/v1/now-playing"), {
        data: { playing: true, title: "Harbor Lanterns", artist: "Paper Boats", duration_ms: 120000, position_ms: 30000 },
        headers: { Authorization: `Bearer ${token}` },
      }));
      await p.locator(".lyrics-line-text").getByText(HARBOR[2], { exact: true }).waitFor();
      await oneLine(p.getByRole("button", { name: t.pill(0) }), `${name} ${lang} lyrics pill`);
      await fits(p, `${name} ${lang} lyrics`);
      await shot(p, `lyrics-pill-${tag}`);

      // Listen & sing (recognition mocked): its "Sharing · 0" button.
      await p.route(/\/api\/recognize\/key$/, (r) => r.fulfill({ json: { configured: true, hint: "…k3y9" } }));
      await p.route(/\/api\/recognize$/, (r) => r.fulfill({ json: {
        matched: true, title: "Harbor Lanterns", artist: "Paper Boats", track_id: "netease-fixture-101",
        duration_ms: 120000, position_ms: 30000, exact: true, alternatives: [],
      } }));
      await p.goto(url("/listen"));
      await p.getByRole("button", { name: t.listen, exact: true }).waitFor();
      await shot(p, `listen-idle-sharing-${tag}`);
      await oneLine(p.getByRole("button", { name: t.pill(0) }), `${name} ${lang} listen button (idle)`);
      await fits(p, `${name} ${lang} listen idle`);
      await p.getByRole("button", { name: t.listen, exact: true }).click();
      await p.locator(".lyrics-line-text").getByText(HARBOR[2], { exact: true }).waitFor();
      await oneLine(p.getByRole("button", { name: t.pill(0) }), `${name} ${lang} listen button`);
      await fits(p, `${name} ${lang} listen`);
      await shot(p, `listen-sharing-${tag}`);
      assert.deepEqual(errors, []);
      console.log(`${name} ${lang}: ok`);
    } finally {
      await ctx.close();
    }
  }
}

const FLOWS = [
  { name: "en-car", run: takeover, lang: "en", device: "car" },
  { name: "zh-car", run: takeover, lang: "zh", device: "car" },
  { name: "en-phone", run: takeover, lang: "en", device: "phone" },
  { name: "zh-phone", run: takeover, lang: "zh", device: "phone" },
  { name: "hdr-car", run: headers, device: "car" },
  { name: "hdr-phone", run: headers, device: "phone" },
  { name: "hdr-small", run: headers, device: "small" },
];

// Full Chromium honors the secure-origin flag for Listen's fake microphone.
const browsers = await Promise.all([0, 1, 2].map(() => chromium.launch({ channel: "chromium", args: [
  `--unsafely-treat-insecure-origin-as-secure=${base.origin}`,
  "--use-fake-device-for-media-stream",
  "--use-fake-ui-for-media-stream",
] })));
try {
  for (const flow of FLOWS) {
    if (ONLY && !ONLY.includes(flow.name)) continue;
    await flow.run({ ...flow, browsers });
    console.log(`${flow.name}: ok`);
  }
} finally {
  await Promise.all(browsers.map((b) => b.close()));
}
