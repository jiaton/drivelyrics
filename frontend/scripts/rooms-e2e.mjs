// Rooms end to end: a host and two guests in separate browsers, against a disposable
// real backend (DEV_LOGIN) whose lyrics providers point at
// backend/tests/fixtures/rooms_provider.py, and the built frontend. See AGENTS.md,
// "Rooms browser and release checks".
//
// Env: BASE (required), SHOTS=dir (screenshots), ONLY=flow names (comma list),
//      RESTART_DIR=dir shared with a restart helper on the host: the script writes
//      `restart.request` there and waits for `restart.done` (the helper restarts the
//      backend on the same database). Without it the restart step is skipped.
//      RESTART_DOWN_S=n (written into the request): keep the backend down n seconds,
//      e.g. 50 — longer than the host's 45 s lease.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync, rmSync, writeFileSync } from "node:fs";
import { chromium } from "playwright";

const base = new URL(process.env.BASE);
assert.equal(base.protocol, "http:");
const url = (path) => new URL(path, base).href;
const SHOTS = process.env.SHOTS;
const ONLY = process.env.ONLY ? process.env.ONLY.split(",") : null;
const RESTART_DIR = process.env.RESTART_DIR;
const RESTART_DOWN_S = process.env.RESTART_DOWN_S ?? "0";
const devices = {
  car: { viewport: { width: 1180, height: 800 } },
  phone: { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 3 },
  small: { viewport: { width: 320, height: 640 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 },
};

// The fixture's songs: cues at 1, 20, 25 and 90 s.
const HARBOR = ["Blue lanterns wake", "Paper boats are turning", "Light across the bay", "The harbor stays awake"];
const FERRY = ["The evening ferry leaves", "Lanterns mark the shore", "We count the lights together", "One more boat returns"];
const GAP_MS = 5_000; // line 2 → line 3; line 3 then stays 65 s, long enough to check joins

const re = (en, zh) => new RegExp(`^(?:${en}|${zh})$`, "i");
const L = {
  startRoom: re("Share lyrics", "共享歌词"),
  stop: re("Stop following", "停止跟随|停止同步"),
  join: re("Join shared lyrics", "加入共享歌词"),
  joinRoom: re("Join", "加入共享"),
  code: re("Share code", "共享码"),
  alias: re("Name to share.*", "分享名称.*"),
  done: re("Done", "完成"),
  results: re("Results", "结果"),
  endRoom: re("Stop sharing", "结束共享"),
  rotate: re("Create new code", "生成新码"),
  ended: re("Sharing has ended", "共享已结束"),
  invalid: re("Check the share code and try again\\.", "请检查共享码后重试。"),
  timing: re("Lyrics timing", "歌词时序"),
  earlier: re("Advance by 0.25 seconds", "提前 0.25 秒"),
  display: re("Display settings", "显示设置"),
  translation: re("Translation", "翻译"),
  close: re("Close", "关闭"),
  roomPill: /^(Sharing|共享中) · \d+$/,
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

/** No sideways scrolling: the document fits and no layout container scrolls on X. */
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

const active = (page) => page.locator(".lyrics-line.active .lyrics-line-text");
async function activeIs(page, text, timeout = 15_000) {
  await active(page).filter({ hasText: new RegExp(`^${text}$`) }).waitFor({ timeout });
}

/** Wall-clock ms at which `text` becomes the active line (polled every 25 ms in the page). */
function whenActive(page, text, timeout = 15_000) {
  return page.evaluate(({ text, timeout }) => new Promise((resolve, reject) => {
    const start = Date.now();
    const timer = setInterval(() => {
      const current = document.querySelector(".lyrics-line.active .lyrics-line-text")?.textContent;
      if (current === text) { clearInterval(timer); resolve(Date.now()); }
      else if (Date.now() - start > timeout) { clearInterval(timer); reject(new Error(`"${text}" never active (at "${current}")`)); }
    }, 25);
  }), { text, timeout });
}

async function lock(host, text) {
  await host.locator(".lyrics-line-text").getByText(text, { exact: true }).click();
  const at = Date.now();
  await host.getByRole("button", { name: L.stop }).waitFor();
  return at;
}

async function openSheet(host) {
  await host.getByRole("button", { name: L.roomPill }).first().click();
  const sheet = host.getByRole("dialog");
  await sheet.waitFor();
  return sheet;
}

async function readCode(sheet) {
  const code = (await sheet.getByText(/^[2-9A-Z]{3} [2-9A-Z]{3}$/).textContent()).replace(" ", "");
  assert.match(code, /^[23456789ABCDEFGHJKMNPQRSTVWXYZ]{6}$/);
  return code;
}

async function restartBackend(guests) {
  rmSync(`${RESTART_DIR}/restart.done`, { force: true });
  writeFileSync(`${RESTART_DIR}/restart.request`, RESTART_DOWN_S);
  for (let i = 0; !existsSync(`${RESTART_DIR}/restart.done`); i++) {
    assert.ok(i < 600 + Number(RESTART_DOWN_S) * 10, "backend restart helper didn't answer");
    await new Promise((r) => setTimeout(r, 100));
  }
  // Guests noticed the drop (heartbeat watchdog or a refused reconnect) and came back.
  for (const g of guests) await g.getByText(re("Reconnecting…", "正在重新连接…")).or(active(g)).first().waitFor();
}

async function flow({ name, lang, hostDevice, typedDevice, linkDevice, full, browsers }) {
  const locale = lang === "zh" ? "zh-CN" : "en-US";
  const contexts = await Promise.all([hostDevice, typedDevice, linkDevice, linkDevice].map((d, i) =>
    browsers[i % browsers.length].newContext({ ...devices[d], locale, reducedMotion: "reduce" })));
  const [hostCtx, typedCtx, linkCtx, lateCtx] = contexts;
  const errors = [];
  const pages = await Promise.all(contexts.slice(0, 3).map((c) => c.newPage()));
  for (const p of pages) p.on("pageerror", (e) => errors.push(e.message));
  const [host, typed, linked] = pages;
  const tag = (device) => `${device}-${lang}`;
  try {
    await ok(await hostCtx.request.post(url("/api/auth/dev-login"), { data: { email: `rooms-${randomUUID()}@example.test` } }));
    await ok(await hostCtx.request.put(url("/api/preferences"), { data: { sync_offset_ms: 0, show_translation: false } }));

    // Host: search, open a song, lock a line, start a room.
    await host.goto(url(`/search?${new URLSearchParams({ q: "Harbor Lanterns", song: "netease:101" })}`));
    await lock(host, HARBOR[2]);
    await host.getByRole("button", { name: L.startRoom }).click();
    let sheet = host.getByRole("dialog");
    await sheet.getByRole("textbox", { name: L.alias }).fill("Mika");
    await sheet.getByRole("button", { name: L.startRoom }).click();
    const code = await readCode(sheet);
    await fits(host, `${name} host invite`);
    await shot(host, `host-invite-${tag(hostDevice)}`);
    await sheet.getByRole("button", { name: L.done }).click();

    // Guest 1: landing → "Join shared lyrics" → types the code (lower case, hyphen).
    await typed.goto(url("/"));
    const joinLink = typed.getByRole("link", { name: L.join });
    await joinLink.waitFor();
    await fits(typed, `${name} landing`);
    await shot(typed, `landing-join-${tag(typedDevice)}`);
    await joinLink.click();
    await typed.waitForURL(url("/r"));
    const box = typed.getByRole("textbox", { name: L.code });
    await box.waitFor();
    await fits(typed, `${name} /r entry`);
    await shot(typed, `r-entry-${tag(typedDevice)}`);
    await box.fill(`${code.slice(0, 3).toLowerCase()}-${code.slice(3)}`);
    await typed.getByRole("button", { name: L.joinRoom }).click();
    await activeIs(typed, HARBOR[2]);
    await typed.getByText(/Mika/).first().waitFor();

    // Guest 2: the direct link; the code leaves the address bar.
    await linked.goto(url(`/r/${code}`));
    await activeIs(linked, HARBOR[2]);
    assert.equal(new URL(linked.url()).pathname, "/r");
    await linked.getByText(/Mika.* · 2$/).first().waitFor();
    await host.getByRole("button", { name: re("Sharing · 2", "共享中 · 2") }).waitFor();
    await fits(typed, `${name} guest live`);
    await fits(linked, `${name} guest live`);
    await shot(typed, `guest-live-${tag(typedDevice)}`);
    await shot(linked, `guest-live-${tag(linkDevice)}`);
    await shot(host, `host-search-pill-${tag(hostDevice)}`);

    // Track change: back to the results, another song, another line.
    await host.getByRole("button", { name: L.results }).click();
    await host.getByText("Evening Ferry", { exact: true }).first().click();
    await lock(host, FERRY[2]);
    await Promise.all([activeIs(typed, FERRY[2]), activeIs(linked, FERRY[2])]);
    await typed.getByText(/Evening Ferry/).first().waitFor();

    if (full) {
      // Guest 1 runs 1 s early (4 taps); guest 2 doesn't. Same line timing otherwise.
      await typed.getByRole("button", { name: L.timing }).click();
      for (let i = 0; i < 4; i++) await typed.getByRole("button", { name: L.earlier }).click();
      await typed.getByText(/^\+1 (s|秒)$/).first().waitFor();
      await fits(typed, `${name} guest timing`);
      await typed.keyboard.press("Escape");

      const measure = async (expectHostMs, label) => {
        // From a line 19 s long, so no screen can still be on the line measured.
        await lock(host, FERRY[0]);
        await Promise.all([host, typed, linked].map((p) => activeIs(p, FERRY[0])));
        const at = await lock(host, FERRY[1]);
        const [h, g1, g2] = await Promise.all([host, typed, linked].map((p) => whenActive(p, FERRY[2])));
        const r = { host: h - at, typed: g1 - at, linked: g2 - at };
        console.log(`${name} ${label}: line change after lock (ms)`, r);
        assert.ok(Math.abs(r.host - expectHostMs) < 600, `${label}: host ${r.host} vs ${expectHostMs}`);
        assert.ok(Math.abs(r.linked - r.host) < 500, `${label}: linked guest off the host by ${r.linked - r.host}`);
        assert.ok(Math.abs(r.typed - r.host + 1000) < 500, `${label}: typed guest not 1 s early: ${r.typed - r.host}`);
      };
      await measure(GAP_MS, "offset 0");

      // The host's timing (sync_offset_ms) moves the host's Search screen and every guest.
      await ok(await hostCtx.request.put(url("/api/preferences"), { data: { sync_offset_ms: 2000 } }));
      await host.reload();
      await host.getByRole("button", { name: L.stop }).waitFor();
      await typed.getByRole("button", { name: L.timing }).click();
      await typed.getByText(/^\+3 (s|秒)$/).first().waitFor({ timeout: 10_000 }); // baseline 2 + own 1
      await typed.getByText(/^\+1 (s|秒)$/).first().waitFor(); // own adjustment kept
      await typed.keyboard.press("Escape");
      await measure(GAP_MS - 2000, "offset +2 s");

      // Translation is a guest's own choice.
      const hostTranslations = await host.locator(".lyrics-line-translation").count();
      const before = await typed.locator(".lyrics-line-translation").count();
      await typed.getByRole("button", { name: L.display }).click();
      await typed.getByRole("switch", { name: L.translation }).click({ force: true });
      const after = await typed.locator(".lyrics-line-translation").count();
      assert.notEqual(before > 0, after > 0, "guest translation toggle changed nothing");
      assert.equal(await host.locator(".lyrics-line-translation").count(), hostTranslations);
      assert.equal(await linked.locator(".lyrics-line-translation").count() > 0, lang === "zh");
      await typed.keyboard.press("Escape");

      // Backend restart: the persisted Search anchor brings the room back as it was.
      if (RESTART_DIR) {
        await lock(host, FERRY[2]);
        await restartBackend([typed, linked]);
        // A guest joining only now gets the line from the server's restored anchor.
        const newcomer = await lateCtx.newPage();
        newcomer.on("pageerror", (e) => errors.push(e.message));
        await newcomer.goto(url(`/r/${code}`));
        await activeIs(newcomer, FERRY[2], 30_000);
        await Promise.all([activeIs(typed, FERRY[2], 30_000), activeIs(linked, FERRY[2], 30_000)]);
        await host.getByRole("button", { name: re("Sharing · 3", "共享中 · 3") }).waitFor({ timeout: 30_000 });
        await newcomer.close();
        await host.getByRole("button", { name: re("Sharing · 2", "共享中 · 2") }).waitFor({ timeout: 30_000 });
        // The host still controls the room: a line locked now reaches the guests (an
        // outage longer than the lease used to leave the host silently without control).
        await lock(host, FERRY[1]);
        await Promise.all([activeIs(typed, FERRY[1], 10_000), activeIs(linked, FERRY[1], 10_000)]);
        console.log(`${name}: room restored after a backend restart`);
      }
    }

    // New code: the old one is refused, joined guests stay.
    sheet = await openSheet(host);
    await sheet.getByRole("button", { name: L.rotate }).click();
    await sheet.getByRole("button", { name: L.rotate }).click();
    await sheet.getByText(/^[2-9A-Z]{3} [2-9A-Z]{3}$/).filter({ hasNotText: `${code.slice(0, 3)} ${code.slice(3)}` }).waitFor();
    const fresh = await readCode(sheet);
    assert.notEqual(fresh, code);
    await sheet.getByRole("button", { name: L.done }).click();
    const late = await lateCtx.newPage(); // a tab of its own: no grant in its sessionStorage
    late.on("pageerror", (e) => errors.push(e.message));
    await late.goto(url("/r"));
    await late.getByRole("textbox", { name: L.code }).fill(code);
    await late.getByRole("button", { name: L.joinRoom }).click();
    await late.getByText(L.invalid).waitFor();
    await lock(host, FERRY[2]);
    await Promise.all([activeIs(typed, FERRY[2]), activeIs(linked, FERRY[2])]);

    // The lyrics-screen header: the host leaves search in the app (no player → the
    // empty home). A reload or a closed tab would not stop sharing; this does.
    await host.getByRole("button", { name: re("Exit search", "退出搜索") }).click();
    const pill = host.getByRole("button", { name: L.roomPill });
    await pill.waitFor();
    await fits(host, `${name} host home`);
    await shot(host, `host-header-pill-${tag(hostDevice)}`);
    await typed.getByText(re("Waiting for the host to share a song\\.", "等待主持人分享歌曲。")).first().waitFor();

    // End: guests see the end, lyrics cleared.
    await pill.click();
    sheet = host.getByRole("dialog");
    await sheet.getByRole("button", { name: L.endRoom }).click();
    await sheet.getByRole("button", { name: L.endRoom }).click();
    await Promise.all([typed.getByText(L.ended).waitFor(), linked.getByText(L.ended).waitFor()]);
    assert.equal(await typed.locator(".lyrics-line").count(), 0);
    assert.equal(await linked.locator(".lyrics-line").count(), 0);
    await fits(typed, `${name} guest ended`);
    await shot(typed, `guest-ended-${tag(typedDevice)}`);
    await shot(linked, `guest-ended-${tag(linkDevice)}`);
    assert.equal(await pill.count(), 0);
    assert.deepEqual(errors, []);
    console.log(`${name}: ok`);
  } catch (error) {
    if (SHOTS) {
      for (const [i, c] of contexts.entries()) {
        for (const [j, p] of c.pages().entries()) await p.screenshot({ path: `${SHOTS}/FAIL-${name}-${i}-${j}.png` }).catch(() => {});
      }
    }
    throw error;
  } finally {
    await Promise.all(contexts.map((c) => c.close()));
  }
}

const preflight = await fetch(url("/api/auth/me"));
assert.ok(preflight.ok);
assert.equal((await preflight.json()).dev_login, true, "Use a disposable local backend");
const browsers = [await chromium.launch(), await chromium.launch()];
const FLOWS = [
  { name: "en-car", lang: "en", hostDevice: "car", typedDevice: "phone", linkDevice: "car", full: true },
  { name: "zh-car", lang: "zh", hostDevice: "car", typedDevice: "phone", linkDevice: "car", full: true },
  { name: "en-phone", lang: "en", hostDevice: "phone", typedDevice: "car", linkDevice: "phone", full: false },
  { name: "zh-phone", lang: "zh", hostDevice: "phone", typedDevice: "car", linkDevice: "phone", full: false },
  { name: "en-small", lang: "en", hostDevice: "small", typedDevice: "small", linkDevice: "small", full: false },
  { name: "zh-small", lang: "zh", hostDevice: "small", typedDevice: "small", linkDevice: "small", full: false },
];
try {
  for (const f of FLOWS) if (!ONLY || ONLY.includes(f.name)) await flow({ ...f, browsers });
} finally {
  await Promise.all(browsers.map((b) => b.close()));
}
