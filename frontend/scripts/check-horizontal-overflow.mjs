// No page may scroll sideways on a phone. Loads every screen at 390×844@3 and 320×640@2, EN and
// zh. Fails on horizontal overflow in the document, kit pages, dialogs, and other layout
// containers. Tables with their own scroll region may scroll within the viewport.
//
// Needs local Vite proxying to a dev backend with DEV_LOGIN and a throwaway DB.
// See AGENTS.md for the browser gate. Lyrics, search and microphone recognition use fixtures.
// env: BASE (required), SIZES (phone,small), LANGS (en,zh),
//      ONLY (comma list of screen names), SHOTS=prefix (also save a screenshot per view,
//      shots/<prefix>-<screen>-<size>-<lang>.png)
import assert from "node:assert/strict";
import { chromium } from "playwright";

const BASE = new URL(process.env.BASE);
assert.equal(BASE.protocol, "http:", "Use the local dev server");
const url = (path) => new URL(path, BASE).href;
const me = await fetch(url("/api/auth/me"), { redirect: "error", signal: AbortSignal.timeout(10_000) });
assert.ok(me.ok, `Local auth status: HTTP ${me.status}`);
assert.equal((await me.json()).dev_login, true, "Use a throwaway backend with DEV_LOGIN enabled");

const SIZE_OPTS = {
  phone: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true },
  small: { viewport: { width: 320, height: 640 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
  car: { viewport: { width: 1180, height: 800 }, deviceScaleFactor: 1 },
};
const SIZES = (process.env.SIZES ?? "phone,small").split(",");
const LANGS = (process.env.LANGS ?? "en,zh").split(",");
const ONLY = process.env.ONLY ? process.env.ONLY.split(",") : null;
const SHOTS = process.env.SHOTS ?? "";
const OWNER = "owner.with.a.rather.long.address@example.com"; // the backend's OWNER_EMAIL: admin
// A fresh account for the Spotify setup page (no app, no feed); a long address on purpose.
const NEWBIE = "someone.with.a.rather.long.address@example.com";
const RECONNECT = "reconnect@example.com";

const L = [
  [12400, "Lanterns on the water, drifting out of view", "水面上的灯笼，漂出了视线"],
  [17900, "Every ferry leaving hums a different blue", "每一班离港的渡轮，哼着不同的蓝"],
  [23300, "I kept your paper map inside my winter coat", "我把你的纸地图，藏在冬天的大衣里"],
  [28800, "Folded at the corner where the river spoke", "折在河流开口说话的那个角落"],
  [36200, "Oh, the neon harbor, burning soft and slow", "啊，霓虹港口，温柔而缓慢地燃烧"],
  [41700, "Holding every light we never let go", "守着我们从未放手的每一盏灯"],
];
const lyrics = (source, song_id) => ({ lines: L.map(([t, text]) => ({ t, text })), translation_lines: L.map(([t, , text]) => ({ t, text })), source, song_id, manual: false, cantonese: false, romanization_lines: [], synced: true });
const cand = (source, song_id, name, artists, album, duration_ms, selected = false) => ({ source, song_id, name, artists, album, duration_ms, score: 0, selected, wrong_source: null, synced: true });
const candidates = [
  cand("netease", "101", "Neon Harbor", ["Mira Vale"], "Night Ferries", 232000, true),
  cand("lrclib", "201", "Neon Harbor", ["Mira Vale"], "Night Ferries", 231000),
  cand("netease", "102", "Neon Harbor (Live at Pier Nine, Extended Midnight Version)", ["Mira Vale"], "Pier Nine Sessions", 271000),
  cand("netease", "104", "Neon Harbour", ["The Tidewater Choir", "Ana Ruiz", "Ferdinand Oyelaran-Whitcombe"], "Covers, Vol. 2", 238000),
  cand("netease", "105", "霓虹港", ["林夏"], "夜航", 233000),
];

/** In the page: what scrolls sideways, and the culprits. */
function measure(vw) {
  const doc = document.documentElement.scrollWidth;
  const label = (el) => {
    const cls = typeof el.className === "string" ? el.className.split(/\s+/).filter(Boolean).slice(0, 2).join(".") : "";
    const text = (el.textContent || "").trim().replace(/dlf_\S+/g, "[feed token]").replace(/\s+/g, " ").slice(0, 40);
    return `<${el.tagName.toLowerCase()}${cls ? "." + cls : ""}>${text ? ` "${text}"` : ""}`;
  };
  const scrollers = [...document.querySelectorAll("*")].filter((el) => {
    const ox = getComputedStyle(el).overflowX;
    // Admin's explicit Mantine Table.ScrollContainer may scroll its own data.
    if (el.classList.contains("mantine-Table-scrollContainer") && el.getBoundingClientRect().right <= vw) return false;
    return (ox === "auto" || ox === "scroll") && el.clientWidth > 0 && el.scrollWidth > el.clientWidth;
  });
  // Visible boxes past the right edge, unless an ancestor clips them (overflow hidden/clip).
  const clipped = (el) => {
    for (let a = el.parentElement; a && a !== document.body; a = a.parentElement) {
      const cs = getComputedStyle(a);
      if ((cs.overflowX === "hidden" || cs.overflowX === "clip") && a.getBoundingClientRect().right <= vw + 0.5) return true;
    }
    return false;
  };
  const past = [...document.body.querySelectorAll("*")].filter((el) => {
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0 || r.right <= vw + 0.5) return false;
    const cs = getComputedStyle(el);
    return cs.visibility !== "hidden" && !clipped(el);
  });
  const set = new Set(past);
  const deepest = past.filter((el) => ![...el.querySelectorAll("*")].some((c) => set.has(c)));
  const culprits = deepest
    .map((el) => ({ el, r: el.getBoundingClientRect() }))
    .sort((a, b) => b.r.right - a.r.right)
    .slice(0, 8)
    .map(({ el, r }) => `${label(el)} right=${Math.round(r.right)} width=${Math.round(r.width)}`);
  return {
    doc,
    scrollers: scrollers.map((el) => `${label(el)} scrollWidth=${el.scrollWidth} > clientWidth=${el.clientWidth}`),
    culprits,
  };
}

async function json(response) {
  assert.ok(response.ok(), `${new URL(response.url()).pathname}: HTTP ${response.status()}`);
  return response.status() === 204 ? null : response.json();
}

// Full Chromium honors the secure-origin flag for the fake microphone.
const b = await chromium.launch({ channel: "chromium", args: [
  `--unsafely-treat-insecure-origin-as-secure=${BASE.origin}`,
  "--use-fake-device-for-media-stream",
  "--use-fake-ui-for-media-stream",
] });
const failures = [];
let checked = 0;

for (const size of SIZES) {
  for (const lang of LANGS) {
    const opts = { ...SIZE_OPTS[size], locale: lang === "zh" ? "zh-CN" : "en-US", reducedMotion: "reduce" };
    const vw = opts.viewport.width;
    const newCtx = async (email) => {
      const ctx = await b.newContext(opts);

      const p = await ctx.newPage();
      const errors = [];
      p.on("pageerror", (error) => errors.push(error.message));
      p.on("response", (response) => {
        if (new URL(response.url()).origin === BASE.origin && !response.ok() &&
            response.status() >= 400 && new URL(response.url()).pathname.startsWith("/api/")) {
          errors.push(`${new URL(response.url()).pathname}: HTTP ${response.status()}`);
        }
      });
      p.on("close", () => {
        failures.push(...errors.map((error) => `${size} ${lang}: ${error}`));
      });
      await p.route(/\/api\/lyrics\?/, (r) => r.fulfill({ json: lyrics("netease", "101") }));
      await p.route(/\/api\/lyrics\/candidates\?/, (r) => r.fulfill({ json: { candidates } }));
      await p.route(/\/api\/lyrics\/song\?/, (r) => r.fulfill({ json: lyrics("lrclib", "201") }));
      await p.route(/\/api\/lyrics\/search\?/, (r) => r.fulfill({ json: { results: candidates.map(({ source, song_id, name, artists, album, duration_ms }) => ({ source, song_id, name, artists, album, duration_ms, synced: true })) } }));
      if (email) await j(ctx, "/api/auth/dev-login", "POST", { email });
      return { ctx, p };
    };
    const j = async (ctx, path, method, data, headers) =>
      json(await ctx.request.fetch(url(path), { method, data, headers }));

    const check = async (p, name) => {
      if (ONLY && !ONLY.includes(name)) return;
      await p.evaluate(() => document.fonts.ready);
      await p.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      const m = await p.evaluate(measure, vw);
      checked++;
      const bad = m.doc > vw || m.scrollers.length > 0;
      const tag = `${name} ${size} ${vw}px ${lang}`;
      if (bad) {
        failures.push(tag);
        console.log(`FAIL ${tag}: document scrollWidth=${m.doc}`);
        for (const s of m.scrollers) console.log(`  scrolls sideways: ${s}`);
        for (const c of m.culprits) console.log(`  past the edge: ${c}`);
      } else console.log(`ok   ${tag}`);
      if (SHOTS) await p.screenshot({ path: `shots/${SHOTS}-${name}-${size}-${lang}.png`, animations: "disabled" });
    };
    const want = (...names) => !ONLY || names.some((n) => ONLY.includes(n));
    const localized = (en, zh) => lang === "zh" ? zh : en;
    const go = async (p, path) => {
      const response = await p.goto(url(path));
      assert.ok(response?.ok(), `Could not load ${path}`);
    };

    if (want("landing", "privacy", "pair-signedout")) {
      const { ctx, p } = await newCtx(null);
      if (want("landing")) {
        await go(p, "/");
        await p.getByRole("heading", { name: localized("Ready for the next drive?", "下一程，准备好了吗？") }).waitFor();
        await check(p, "landing");
      }
      if (want("privacy")) {
        await go(p, "/privacy");
        await p.getByRole("heading", { name: localized("Privacy", "隐私说明"), exact: true }).waitFor();
        await check(p, "privacy");
      }
      if (want("pair-signedout")) {
        await go(p, "/pair?code=ABC123");
        await p.getByText(localized(/^Sign in here first/, /^请先在这里登录/)).waitFor();
        await check(p, "pair-signedout");
      }
      await ctx.close();
    }

    if (want("empty", "setup")) {
      const { ctx, p } = await newCtx(NEWBIE);
      if (want("empty")) {
        await go(p, "/");
        await p.getByRole("heading", { name: localized("Lyrics, ready when you are", "歌词，随时可用") }).waitFor();
        await check(p, "empty");
      }
      if (want("setup")) {
        await go(p, "/spotify/setup");
        await p.getByRole("link", { name: "developer.spotify.com/dashboard" }).waitFor();
        await check(p, "setup");
      }
      await ctx.close();
    }

    if (want("empty-disconnected")) {
      const { ctx, p } = await newCtx(RECONNECT);
      await j(ctx, "/api/spotify/app", "PUT", { client_id: "a".repeat(32), client_secret: "b".repeat(32) });
      await go(p, "/");
      await p.getByRole("heading", { name: localized("Spotify disconnected", "Spotify 已断开") }).waitFor();
      await check(p, "empty-disconnected");
      await ctx.close();
    }

    if (!want("pair", "link", "feed", "devices", "search", "search-song", "listen-setup", "listen", "listen-following", "admin", "lyrics", "settings", "picker", "picker-preview")) continue;

    const { ctx, p } = await newCtx(OWNER);
    await j(ctx, "/api/preferences", "PUT", { show_translation: true, show_album_art: true, sync_offset_ms: -500 });

    if (want("pair")) {
      const started = await j(ctx, "/api/auth/pair/start", "POST", undefined, { "user-agent": "Mozilla/5.0 (X11; Linux x86_64) Chrome/136.0 Safari/537.36 Tesla/2026.26" });
      await go(p, `/pair?code=${started.code}`);
      await p.getByRole("button", { name: localized("Approve", "批准") }).and(p.locator("button:enabled")).waitFor();
      await check(p, "pair");
    }
    if (want("link")) {
      const started = await j(ctx, "/api/feed/v1/link", "POST", { client_name: "Home Assistant on the garage server" });
      await go(p, `/link?code=${encodeURIComponent(started.code)}`);
      await p.getByText(started.code, { exact: true }).waitFor();
      await check(p, "link");
    }
    if (want("feed")) {
      await go(p, "/feed");
      const create = p.getByRole("button", { name: localized("Create token", "创建密钥") });
      const tokenResponse = p.waitForResponse((r) => r.url() === url("/api/feed/tokens") && r.request().method() === "POST");
      await create.click();
      const { token, info } = await json(await tokenResponse);
      await p.getByText(token, { exact: true }).first().waitFor();
      await check(p, "feed");
      await j(ctx, `/api/feed/tokens/${info.id}`, "DELETE");
    }
    if (want("devices")) {
      await go(p, "/devices");
      await p.getByText(localized("· this device", "· 本机"), { exact: true }).waitFor();
      await p.getByRole("button", { name: localized("Sign out everywhere", "所有设备都退出") }).waitFor();
      await check(p, "devices");
    }
    if (want("search")) {
      await go(p, "/search?q=neon%20harbor");
      await p.getByText("Neon Harbour", { exact: true }).waitFor();
      await check(p, "search");
    }
    if (want("search-song")) {
      await go(p, "/search?q=neon%20harbor&song=lrclib%3A201");
      await p.getByText("Lanterns on the water", { exact: false }).first().waitFor();
      await check(p, "search-song");
    }
    if (want("listen-setup")) {
      await p.route(/\/api\/recognize\/key$/, (r) => r.fulfill({ json: { configured: false, hint: null } }));
      await go(p, "/listen");
      await p.getByRole("heading", { name: localized("Your AudD key", "你的 AudD 密钥") }).waitFor();
      await check(p, "listen-setup");
      await p.unroute(/\/api\/recognize\/key$/);
    }
    if (want("listen", "listen-following")) {
      await p.route(/\/api\/recognize\/key$/, (r) => r.fulfill({ json: { configured: true, hint: "…k3y9" } }));
      await go(p, "/listen");
      const listen = p.getByRole("button", { name: localized("Listen", "开始识别"), exact: true });
      await listen.waitFor();
      await check(p, "listen");
      if (want("listen-following")) {
        await p.route(/\/api\/recognize$/, (r) => r.fulfill({ json: {
          matched: true, title: "Neon Harbor (Live at Pier Nine, Extended Midnight Version)",
          artist: "Mira Vale, The Tidewater Choir", track_id: "fixture", duration_ms: 232000,
          position_ms: 30000, exact: true, alternatives: [],
        } }));
        await listen.click();
        await p.getByText("Lanterns on the water", { exact: false }).first().waitFor();
        await check(p, "listen-following");
      }
    }
    if (want("admin")) {
      await go(p, "/admin");
      await p.getByRole("heading", { name: "Stats", exact: true }).waitFor();
      await p.getByRole("heading", { name: "Users", exact: true }).waitFor();
      await check(p, "admin");
    }

    if (want("lyrics", "settings", "picker", "picker-preview")) {
      const { token, info } = await j(ctx, "/api/feed/tokens", "POST", { name: "no-hscroll" });
      await j(ctx, "/api/now-playing/source", "PUT", { source: "feed" });
      const stream = p.waitForResponse(url("/api/now-playing/stream"));
      await go(p, "/");
      assert.ok((await stream).ok(), "Now-playing stream did not open");
      await j(ctx, "/api/feed/v1/now-playing", "POST", { playing: true, title: "Neon Harbor (Live at Pier Nine, Extended Midnight Version)", artist: "Mira Vale, The Tidewater Choir", duration_ms: 232000, position_ms: 30000 }, { Authorization: `Bearer ${token}` });
      await p.getByText("Lanterns on the water", { exact: false }).first().waitFor();
      await check(p, "lyrics");
      const dialog = p.getByRole("dialog");
      if (want("settings")) {
        await p.getByLabel(localized("Open settings", "打开设置"), { exact: true }).click();
        await dialog.getByText(OWNER, { exact: true }).waitFor();
        await check(p, "settings");
        await p.keyboard.press("Escape");
        await dialog.waitFor({ state: "hidden" });
      }
      if (want("picker", "picker-preview")) {
        await p.getByText(localized("Wrong lyrics?", "歌词不对？"), { exact: true }).click();
        const candidate = dialog.getByText("Neon Harbour", { exact: true });
        await candidate.waitFor();
        await check(p, "picker");
        if (want("picker-preview")) {
          await candidate.click();
          await dialog.getByText("Lanterns on the water", { exact: false }).first().waitFor();
          await check(p, "picker-preview");
        }
      }
      await j(ctx, `/api/feed/tokens/${info.id}`, "DELETE");
    }
    await ctx.close();
  }
}
await b.close();
assert.ok(checked, "No views checked");
assert.deepEqual(failures, [], `Failures in ${checked} views:\n  ${failures.join("\n  ")}`);
console.log(`OK: ${checked} views, none scrolls sideways`);
