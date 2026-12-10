// Rooms from Listen & sing: the host's lyrics timing (sync_offset_ms) moves the host's
// listen screen and the guest alike. Same setup as rooms-e2e.mjs; recognition is
// mocked in the host's browser (a tone as the microphone), lyrics come from the
// fixture provider.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { chromium } from "playwright";

const base = new URL(process.env.BASE);
const url = (path) => new URL(path, base).href;
const OFFSET_MS = 3000;
const LINES = ["Blue lanterns wake", "Paper boats are turning", "Light across the bay"]; // 1, 20, 25 s

function whenActive(page, text) {
  return page.evaluate((text) => new Promise((resolve, reject) => {
    const start = Date.now();
    const timer = setInterval(() => {
      if (document.querySelector(".lyrics-line.active .lyrics-line-text")?.textContent === text) { clearInterval(timer); resolve(Date.now()); }
      else if (Date.now() - start > 15_000) { clearInterval(timer); reject(new Error(`"${text}" never active`)); }
    }, 25);
  }), text);
}

const hostBrowser = await chromium.launch();
const guestBrowser = await chromium.launch();
try {
  const hostCtx = await hostBrowser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, permissions: ["microphone"] });
  await hostCtx.request.post(url("/api/auth/dev-login"), { data: { email: `listen-${randomUUID()}@example.test` } });
  assert.ok((await hostCtx.request.put(url("/api/preferences"), { data: { sync_offset_ms: OFFSET_MS } })).ok());
  // The test origin isn't a secure context, so no real getUserMedia: a tone stands in.
  await hostCtx.addInitScript(() => {
    Object.defineProperty(navigator, "mediaDevices", { value: { getUserMedia: async () => {
      const audio = new AudioContext();
      const tone = audio.createOscillator();
      const out = audio.createMediaStreamDestination();
      tone.connect(out);
      tone.start();
      return out.stream;
    } } });
  });
  const host = await hostCtx.newPage();
  const errors = [];
  host.on("pageerror", (e) => errors.push(e.message));
  await host.route(/\/api\/recognize\/key$/, (r) => r.fulfill({ json: { configured: true, hint: "…test" } }));
  await host.route(/\/api\/recognize$/, (r) => r.fulfill({ json: {
    matched: true, title: "Harbor Lanterns", artist: "Paper Boats", album: null, duration_ms: 120_000,
    track_id: "listen-harbor-lanterns", position_ms: 2_000, exact: true, alternatives: [],
  } }));
  await host.goto(url("/listen"));
  await host.getByRole("button", { name: "Listen", exact: true }).click();
  await host.locator(".lyrics-line.active").waitFor({ timeout: 30_000 });

  await host.getByRole("button", { name: "Share lyrics" }).click();
  const sheet = host.getByRole("dialog");
  await sheet.getByRole("button", { name: "Share lyrics" }).click();
  const code = (await sheet.getByText(/^[2-9A-Z]{3} [2-9A-Z]{3}$/).textContent()).replace(" ", "");
  await sheet.getByRole("button", { name: "Done" }).click();

  const guest = await (await guestBrowser.newContext({ viewport: { width: 1180, height: 800 } })).newPage();
  guest.on("pageerror", (e) => errors.push(e.message));
  await guest.goto(url(`/r/${code}`));
  await guest.locator(".lyrics-line.active").waitFor();

  // "The song is here now": the host taps line 2 (20 s); line 3 (25 s) is 5 s away,
  // minus the host's +3 s timing on both screens.
  await host.locator(".lyrics-line-text").getByText(LINES[1], { exact: true }).click();
  const at = Date.now();
  await guest.locator(".lyrics-line.active .lyrics-line-text").getByText(LINES[1], { exact: true }).waitFor({ timeout: 1_900 });
  const [h, g] = await Promise.all([whenActive(host, LINES[2]), whenActive(guest, LINES[2])]);
  console.log("listen: line change after tap (ms)", { host: h - at, guest: g - at });
  assert.ok(Math.abs(h - at - (5000 - OFFSET_MS)) < 600, `host listen screen ignores its timing: ${h - at}`);
  assert.ok(Math.abs(g - h) < 500, `guest off the host by ${g - h}`);
  assert.deepEqual(errors, []);
  console.log("listen: ok");
} finally {
  await Promise.all([hostBrowser.close(), guestBrowser.close()]);
}
