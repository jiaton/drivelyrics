// Compare a frozen baseline with the candidate, both on local Vite preview.
// BASE and BASELINE must serve the actual builds. Mocked playback stays paused so
// network arrival time and the lyrics clock cannot affect the pixel comparison.
import assert from "node:assert/strict";
import { chromium } from "playwright";

const origins = [process.env.BASELINE, process.env.BASE].map((url) => {
  const origin = new URL(url);
  assert.equal(origin.protocol, "http:");
  return origin.origin;
});
const devices = {
  car: { viewport: { width: 1180, height: 800 } },
  phone: { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 3 },
};
const track = {
  source: "spotify", track_id: "harbor", name: "Harbor Lanterns", artist: "Paper Boats",
  duration_ms: 120_000, progress_ms: 22_000, is_playing: false, fetched_at: 1, album_art_url: null, notice: null,
};
const lyrics = {
  source: "lrclib", song_id: "101", synced: true, cantonese: false, manual: false,
  lines: [
    { t: 1_000, text: "Blue lanterns wake" }, { t: 20_000, text: "Paper boats are turning" },
    { t: 25_000, text: "Light across the bay" }, { t: 90_000, text: "The harbor stays awake" },
  ],
  translation_lines: [], romanization_lines: [],
};
const session = {
  user: { id: 1, email: "listener@example.com", name: "Listener", role: "user" },
  google_enabled: false, github_enabled: false, email_enabled: false, dev_login: false, lyrics_sources: ["lrclib"],
};
const responses = new Map([
  ["/api/auth/me", session],
  ["/api/now-playing/sources", { selected: "spotify", effective: "spotify", spotify_connected: true, feed_enabled: false }],
  ["/api/spotify/status", { connected: true, app_configured: true, client_id: "fixture", redirect_uri: "" }],
  ["/api/preferences", {
    show_translation: false, show_album_art: false, keep_screen_awake: false, show_jyutping: false,
    sync_offset_ms: 0, lyrics_source: "auto",
  }],
  ["/api/lyrics", lyrics],
  ["/api/rooms/current", null],
]);

function installHarness(snapshot) {
  // React's production component names are minified. Identify LyricsView by its
  // unique props and compare props objects across actual fiber commits.
  let previousProps;
  window.lyricRenders = 0;
  window.__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
    supportsFiber: true,
    renderers: new Map(),
    inject: () => 1,
    onCommitFiberRoot(_id, root) {
      const pending = [root.current];
      while (pending.length) {
        const fiber = pending.pop();
        if (fiber.child) pending.push(fiber.child);
        if (fiber.sibling) pending.push(fiber.sibling);
        const props = fiber.memoizedProps;
        if (typeof fiber.type !== "function" || !props?.lines || !props.translationLines || !("nowPlayingRef" in props)) continue;
        if (previousProps !== props) window.lyricRenders++;
        previousProps = props;
        break;
      }
    },
  };

  const NativeEventSource = window.EventSource;
  window.EventSource = class FixtureEventSource extends EventTarget {
    static CONNECTING = 0;
    static OPEN = 1;
    static CLOSED = 2;
    readyState = 0;

    constructor(url, options) {
      super();
      const path = new URL(url, location.href).pathname;
      if (path !== "/api/now-playing/stream") return new NativeEventSource(url, options);
      const name = "now-playing";
      const data = JSON.stringify(snapshot);
      queueMicrotask(() => {
        if (this.readyState === FixtureEventSource.CLOSED) return;
        this.readyState = FixtureEventSource.OPEN;
        this.dispatchEvent(new Event("open"));
        this.dispatchEvent(new MessageEvent(name, { data }));
      });
    }

    close() { this.readyState = FixtureEventSource.CLOSED; }
  };
}

async function capture(browser, origin, options, locale) {
  const context = await browser.newContext({ ...options, locale, reducedMotion: "reduce" });
  try {
    await context.addInitScript(installHarness, track);
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.route("**/api/**", (route) => {
      const path = new URL(route.request().url()).pathname;
      if (!responses.has(path)) {
        errors.push(`Unexpected API request: ${path}`);
        return route.abort();
      }
      return route.fulfill({ json: responses.get(path) });
    });
    assert.equal((await page.goto(origin)).status(), 200);
    await page.locator(".lyrics-line.active").getByText("Paper boats are turning").waitFor();
    await page.evaluate(() => document.fonts.ready);
    const viewport = await page.locator(".lyrics-viewport").boundingBox();
    const image = await page.screenshot({ clip: viewport, animations: "disabled" });
    const screen = await page.screenshot({ animations: "disabled" }); // header included
    const initial = await page.evaluate(() => window.lyricRenders);
    assert.ok(initial > 0, "React probe did not see LyricsView");
    const timing = page.locator(".timing-button");
    await timing.click();
    await page.locator(".timing-capsule.show").waitFor();
    await timing.click();
    await page.locator(".timing-capsule.show").waitFor({ state: "hidden" });
    const final = await page.evaluate(() => window.lyricRenders);
    assert.equal(final - initial, 0, "Opening and closing timing re-rendered LyricsView");
    assert.deepEqual(errors, []);
    return { image, screen, viewport, renders: final - initial };
  } finally {
    await context.close();
  }
}

const browser = await chromium.launch();
try {
  for (const [device, options] of Object.entries(devices)) {
    for (const locale of ["en-US", "zh-CN"]) {
      const before = await capture(browser, origins[0], options, locale);
      const after = await capture(browser, origins[1], options, locale);
      assert.deepEqual(after.viewport, before.viewport, `Lyrics viewport moved (${device} ${locale})`);
      assert.ok(after.image.equals(before.image), `Lyrics pixels changed (${device} ${locale})`);
      assert.ok(after.screen.equals(before.screen), `Screen pixels changed (${device} ${locale})`);
      console.log(`${device} ${locale}: identical lyrics and whole-screen pixels, ${after.renders} extra LyricsView renders`);
    }
  }
} finally {
  await browser.close();
}
