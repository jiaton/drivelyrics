// Run with Playwright installed against local Vite and DEV_LOGIN=true on a throwaway DB.
// BASE defaults to http://localhost:5294. BROWSER_HOST maps localhost to the Vite host
// for Docker runs. SHOTS, when set, is the directory to write PNGs to.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { chromium } from "playwright";

const base = process.env.BASE ?? "http://localhost:5294";
const streamPath = /\/api\/(?:spotify\/)?now-playing\/stream$/;
const variants = {
  car: { viewport: { width: 1180, height: 800 }, deviceScaleFactor: 1 },
  phone: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true },
};
const strings = {
  en: {
    status: "No player connected", fresh: "Lyrics, ready when you are", disconnected: "Spotify disconnected", reconnect: "Reconnect",
    search: "Search lyrics", query: "Song or artist", listen: "Listen & sing", audd: "Your AudD key",
    feed: "Home Assistant & others", feedPage: "Now-playing feed",
    back: "Back to lyrics", spotify: "Connect Spotify",
  },
  zh: {
    status: "未连接播放器", fresh: "歌词，随时可用", disconnected: "Spotify 已断开", reconnect: "重新连接",
    search: "搜索歌词", query: "歌名或歌手", listen: "听歌跟唱", audd: /AudD/,
    feed: "Home Assistant 及其他", feedPage: "推送通道",
    back: "返回歌词", spotify: "连接 Spotify",
  },
};

const browser = await chromium.launch({
  args: process.env.BROWSER_HOST ? [`--host-resolver-rules=MAP localhost ${process.env.BROWSER_HOST}`] : [],
});
const runId = randomUUID();
const heading = (page, name) => page.getByRole("heading", { name, exact: true }).waitFor();
const row = (page, name) => page.getByRole("main").getByRole("button", { name });
const shot = async (page, label) => {
  if (process.env.SHOTS) await page.screenshot({ path: join(process.env.SHOTS, `empty-A-implemented-${label}.png`) });
};

async function devSignIn(page, label) {
  await page.goto(base);
  await page.getByPlaceholder("dev sign-in: you@example.com").fill(`empty-${label}-${runId}@example.test`);
  await page.getByRole("button", { name: "Go", exact: true }).click();
}

async function expectRoute(page, path) {
  await page.waitForURL(base + path);
  assert.equal(new URL(page.url()).pathname, path);
}

async function sendJson(page, path, method, data) {
  const status = await page.evaluate(async ({ path, method, data }) => {
    const response = await fetch(path, {
      method, body: JSON.stringify(data), headers: { "Content-Type": "application/json" },
    });
    return response.status;
  }, { path, method, data });
  assert.ok(status >= 200 && status < 300, `${method} ${path} responded with ${status}`);
}

async function saveDummyApp(page) {
  await sendJson(page, "/api/spotify/app", "PUT", { client_id: "a".repeat(32), client_secret: "b".repeat(32) });
}

async function checkEmpty(device, lang) {
  const copy = strings[lang];
  const context = await browser.newContext({ ...variants[device], locale: lang === "zh" ? "zh-CN" : "en-US" });
  try {
    const page = await context.newPage();
    page.setDefaultTimeout(15_000);
    const streams = [];
    const errors = [];
    page.on("request", (request) => { if (streamPath.test(request.url())) streams.push(request.url()); });
    page.on("pageerror", (error) => errors.push(error.message));

    await devSignIn(page, `${device}-${lang}`);
    await heading(page, copy.fresh);
    await page.getByRole("banner").getByText(copy.status).waitFor();
    const listen = row(page, new RegExp(copy.listen));
    assert.equal(await listen.count(), 1);
    const bounds = await listen.boundingBox();
    assert.ok(bounds && bounds.y >= 0 && bounds.y + bounds.height <= variants[device].viewport.height);
    assert.equal(await page.locator(".kit").count(), 0);
    await shot(page, `${device}-${lang}`);

    await row(page, new RegExp(copy.search)).click();
    await expectRoute(page, "/search");
    await page.getByRole("searchbox", { name: copy.query }).waitFor();
    await page.goBack();
    await heading(page, copy.fresh);

    await listen.click();
    await expectRoute(page, "/listen");
    await page.getByText(copy.audd).first().waitFor();
    await page.goBack();
    await heading(page, copy.fresh);

    await row(page, /Spotify.*Premium/).click();
    await expectRoute(page, "/spotify/setup");
    await page.getByRole("link", { name: "developer.spotify.com/dashboard" }).waitFor();
    await page.getByRole("button", { name: copy.back }).click();
    await expectRoute(page, "/");
    await heading(page, copy.fresh);

    await row(page, new RegExp(copy.feed)).click();
    await expectRoute(page, "/feed");
    await heading(page, copy.feedPage);
    await page.goBack();
    await heading(page, copy.fresh);

    await saveDummyApp(page);
    await page.reload();
    await heading(page, copy.disconnected);
    await page.getByRole("banner").getByText(copy.status).waitFor();
    await shot(page, `dc-${device}-${lang}`);
    await row(page, copy.reconnect).click();
    await expectRoute(page, "/spotify/setup");
    await heading(page, copy.spotify);
    await page.getByRole("link", { name: "developer.spotify.com/dashboard" }).waitFor();

    assert.deepEqual(streams, [], "the empty screen and its setup destinations must never request SSE");
    assert.deepEqual(errors, []);
    console.log(`Passed fresh sign-in, four actions and Reconnect on ${device} ${lang}`);
  } finally {
    await context.close();
  }
}

async function checkDisconnect(feedEnabled) {
  const context = await browser.newContext({ locale: "en-US" });
  try {
    const page = await context.newPage();
    page.setDefaultTimeout(15_000);
    await devSignIn(page, feedEnabled ? "feed-fallback" : "spotify-disconnect");
    await heading(page, strings.en.fresh);
    await saveDummyApp(page);

    if (feedEnabled) {
      await sendJson(page, "/api/feed/tokens", "POST", { name: "empty-state regression" });
    } else {
      for (const [result, message] of [
        ["failed", "Spotify didn't finish connecting. Try again."],
        ["bad-credentials", "Spotify rejected the Client ID / secret."],
      ]) {
        await page.goto(`${base}/?spotify=${result}`);
        await page.getByText(message, { exact: result === "failed" }).waitFor();
        await heading(page, "Connect Spotify");
      }
    }

    // Advertise a linked Spotify app for the initial request only. Once the client
    // receives the SSE sentinel, the real API reports the remaining sources.
    let disconnected = false;
    await page.route("**/api/now-playing/sources", (route) => disconnected
      ? route.continue()
      : route.fulfill({ json: { selected: "spotify", effective: "spotify", spotify_connected: true, feed_enabled: feedEnabled } }));
    let streamRequests = 0;
    await page.route(streamPath, (route) => {
      streamRequests += 1;
      if (disconnected) return route.continue();
      disconnected = true;
      return route.fulfill({ contentType: "text/event-stream", body: "event: spotify-disconnected\ndata: {}\n\n" });
    });

    await page.goto(`${base}/?spotify=connected`);
    await expectRoute(page, "/");
    if (feedEnabled) {
      await page.getByRole("img", { name: "Feed · live" }).waitFor();
      assert.equal(streamRequests, 2, "fallback should open a new stream for the feed");
    } else {
      await heading(page, "Spotify disconnected");
      await page.evaluate(() => window.dispatchEvent(new Event("online")));
      await row(page, "Reconnect").click();
      await expectRoute(page, "/spotify/setup");
      await heading(page, "Connect Spotify");
      assert.equal(streamRequests, 1, "disconnect should close the only stream");
    }
    console.log(`Passed Spotify consent return and SSE disconnect ${feedEnabled ? "with feed fallback" : "to Reconnect"}`);
  } finally {
    await context.close();
  }
}

try {
  for (const device of Object.keys(variants)) {
    for (const lang of Object.keys(strings)) await checkEmpty(device, lang);
  }
  await checkDisconnect(false);
  await checkDisconnect(true);
} finally {
  await browser.close();
}
