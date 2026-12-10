// A live room on the now-playing feed: the host's lyrics screen follows what is pushed,
// the room's one upstream consumer carries it to a guest, track changes included.
// Same setup as rooms-e2e.mjs (fixture lyrics provider, disposable backend).
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { chromium } from "playwright";

const base = new URL(process.env.BASE);
const url = (path) => new URL(path, base).href;
const HARBOR = ["Blue lanterns wake", "Paper boats are turning", "Light across the bay"]; // 1, 20, 25 s
const FERRY = ["The evening ferry leaves", "Lanterns mark the shore", "We count the lights together"];

const activeText = (page, text) => page.locator(".lyrics-line.active .lyrics-line-text").getByText(text, { exact: true });
function whenActive(page, text) {
  return page.evaluate((text) => new Promise((resolve, reject) => {
    const start = Date.now();
    const timer = setInterval(() => {
      if (document.querySelector(".lyrics-line.active .lyrics-line-text")?.textContent === text) { clearInterval(timer); resolve(Date.now()); }
      else if (Date.now() - start > 15_000) { clearInterval(timer); reject(new Error(`"${text}" never active`)); }
    }, 25);
  }), text);
}

const browsers = [await chromium.launch(), await chromium.launch()];
try {
  const hostCtx = await browsers[0].newContext({ viewport: { width: 1180, height: 800 } });
  const api = async (method, path, data, headers) => {
    const r = await hostCtx.request.fetch(url(path), { method, data, headers });
    assert.ok(r.ok(), `${method} ${path}: ${r.status()}`);
    return r.json();
  };
  await api("POST", "/api/auth/dev-login", { email: `feed-room-${randomUUID()}@example.test` });
  await api("PUT", "/api/preferences", { sync_offset_ms: 0 });
  const { token } = await api("POST", "/api/feed/tokens", { name: "rooms e2e" });
  await api("PUT", "/api/now-playing/source", { source: "feed" });
  let lastPush = 0;
  const push = async (body) => {
    await new Promise((r) => setTimeout(r, Math.max(0, lastPush + 600 - Date.now()))); // ≤ 2 pushes a second
    lastPush = Date.now();
    return pushNow(body);
  };
  const pushNow = (body) => api("POST", "/api/feed/v1/now-playing", { playing: true, artist: "Paper Boats", duration_ms: 120_000, ...body },
    { Authorization: `Bearer ${token}` });

  const host = await hostCtx.newPage();
  const errors = [];
  host.on("pageerror", (e) => errors.push(e.message));
  await host.goto(url("/"));
  await push({ title: "Harbor Lanterns", position_ms: 1_000 }); // line 1 lasts 19 s
  await activeText(host, HARBOR[0]).waitFor();

  await host.getByRole("button", { name: "Open settings" }).click();
  await host.getByRole("dialog").getByRole("button", { name: "Share lyrics" }).click();
  const sheet = host.getByRole("dialog");
  await sheet.getByRole("button", { name: "Share lyrics" }).click();
  const code = (await sheet.getByText(/^[2-9A-Z]{3} [2-9A-Z]{3}$/).textContent()).replace(" ", "");
  await sheet.getByRole("button", { name: "Done" }).click();
  await host.getByRole("button", { name: "Sharing · 0" }).waitFor();

  const guest = await (await browsers[1].newContext({ viewport: { width: 390, height: 844 }, isMobile: true })).newPage();
  guest.on("pageerror", (e) => errors.push(e.message));
  await guest.goto(url(`/r/${code}`));
  await activeText(guest, HARBOR[0]).waitFor();
  await host.getByRole("button", { name: "Sharing · 1" }).waitFor();

  // A seek, pushed: both go to line 2, then change line together.
  await push({ title: "Harbor Lanterns", position_ms: 21_000 });
  await Promise.all([activeText(host, HARBOR[1]).waitFor(), activeText(guest, HARBOR[1]).waitFor()]);
  const [h, g] = await Promise.all([whenActive(host, HARBOR[2]), whenActive(guest, HARBOR[2])]);
  console.log("feed: host/guest line change apart (ms)", g - h);
  assert.ok(Math.abs(g - h) < 600, `guest off the host by ${g - h}`);

  // Track change pushed: the guest gets the new song and its lyrics.
  await push({ title: "Evening Ferry", position_ms: 21_000 });
  await Promise.all([activeText(host, FERRY[1]).waitFor(), activeText(guest, FERRY[1]).waitFor()]);
  await guest.getByText(/Evening Ferry/).first().waitFor();
  assert.deepEqual(errors, []);
  console.log("feed: ok");
} finally {
  await Promise.all(browsers.map((b) => b.close()));
}
