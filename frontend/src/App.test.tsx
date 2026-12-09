import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import App from "./App";
import { I18nProvider } from "./i18n";
import type { Sources } from "./features/now-playing/api/useSources";

const fixtures = vi.hoisted(() => {
  const empty: Sources = { selected: "spotify", effective: null, spotify_connected: false, feed_enabled: false };
  return {
    empty,
    sources: empty,
    appConfigured: false,
    useStream: vi.fn(() => ({ nowPlaying: null, status: "connecting", latestRef: { current: null } })),
    useSources: vi.fn(() => ({ sources: fixtures.sources })),
    useMe: vi.fn(() => ({ me: { user: { email: "reader@example.com", role: "user" }, lyrics_sources: ["lrclib"] } })),
  };
});

vi.mock("./lib/nav", () => ({ useLocation: () => "/", navigate: vi.fn() }));
vi.mock("./features/auth/api/useMe", () => ({
  useMe: fixtures.useMe,
}));
vi.mock("./features/now-playing/api/useSources", () => ({ useSources: fixtures.useSources }));
vi.mock("./features/now-playing/api/useNowPlayingStream", () => ({ useNowPlayingStream: fixtures.useStream }));
vi.mock("./features/now-playing/components/RefreshIsland", () => ({ RefreshIsland: () => null }));
vi.mock("./features/spotify-setup/api/useSpotifyStatus", () => ({
  useSpotifyStatus: () => ({ status: { app_configured: fixtures.appConfigured, connected: fixtures.sources.spotify_connected } }),
}));

function screen(pathname = "/", search = "") {
  vi.stubGlobal("window", { location: { pathname, search } });
  return renderToStaticMarkup(<I18nProvider><App /></I18nProvider>);
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("localStorage", { getItem: () => "en" });
  fixtures.sources = fixtures.empty;
  fixtures.appConfigured = false;
});

afterEach(() => vi.unstubAllGlobals());

describe("signed-in lyrics home", () => {
  it("offers all four actions with no source and never mounts the stream", () => {
    const html = screen();
    for (const text of ["No player connected", "Search lyrics", "Listen &amp; sing", "Needs an AudD key", "Premium", "Home Assistant &amp; others"]) {
      expect(html).toContain(text);
    }
    expect(html).not.toContain("Spotify disconnected");
    expect(fixtures.useStream).not.toHaveBeenCalled();
  });

  it("shows Reconnect above the other choices when Spotify has a saved app and no link", () => {
    fixtures.appConfigured = true;
    const html = screen();
    expect(html).toContain("No player connected");
    expect(html).toContain("Spotify disconnected");
    expect(html.indexOf(">Reconnect<")).toBeLessThan(html.indexOf("Works right away"));
    expect(html).not.toContain("Premium");
    expect(fixtures.useStream).not.toHaveBeenCalled();
  });

  it("keeps the lyrics stream when the feed is available after Spotify disconnects", () => {
    fixtures.appConfigured = true;
    fixtures.sources = { ...fixtures.empty, effective: "feed", feed_enabled: true };
    expect(screen()).toContain("Feed · connecting");
    expect(fixtures.useStream).toHaveBeenCalledOnce();
  });

  it("ignores the cached source on a successful consent return", () => {
    fixtures.sources = { ...fixtures.empty, effective: "spotify", spotify_connected: true };
    expect(screen("/", "?spotify=connected")).toContain("Spotify · connecting");
    expect(fixtures.useSources).toHaveBeenCalledWith(false);
  });
});

describe("public room entry", () => {
  it.each(["/r", "/r/K7M4XZ"])("dispatches %s before account or source hooks", (path) => {
    screen(path);
    expect(fixtures.useMe).not.toHaveBeenCalled();
    expect(fixtures.useSources).not.toHaveBeenCalled();
    expect(fixtures.useStream).not.toHaveBeenCalled();
  });
});
