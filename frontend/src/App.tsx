import { Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { NoPlayerScreen } from "./features/now-playing/components/NoPlayerScreen";
import { NowPlayingScreen } from "./features/now-playing/components/NowPlayingScreen";
import { useMe } from "./features/auth/api/useMe";
import { useSpotifyStatus } from "./features/spotify-setup/api/useSpotifyStatus";
import { useSources } from "./features/now-playing/api/useSources";
import { navigate, useLocation } from "./lib/nav";
import { LoadingSpinner } from "./components/ui/LoadingSpinner";
import { ErrorState } from "./components/ui/ErrorState";
import { lazyKit } from "./components/ui/lazyKit";
import { AppFrame } from "./components/ui/AppFrame";
import type { User } from "./features/auth/types";
import { useI18n } from "./i18n";
import { RoomHostProvider } from "./features/rooms/host/RoomHostProvider";

// Screens on the UI kit: each loads with the kit on first show (the lyrics screen never does).
const page = { page: true };
const Landing = lazyKit(() => import("./features/landing/components/Landing").then((m) => m.Landing), page);
const RoomGuest = lazyKit(() => import("./features/rooms/guest/RoomGuest").then((m) => m.RoomGuest), page);
const Privacy = lazyKit(() => import("./features/landing/components/Privacy").then((m) => m.Privacy), page);
const PairApprove = lazyKit(() => import("./features/auth/components/PairApprove").then((m) => m.PairApprove), page);
const LinkApprove = lazyKit(() => import("./features/feed/components/LinkApprove").then((m) => m.LinkApprove), page);
const SpotifySetup = lazyKit(() => import("./features/spotify-setup/components/SpotifySetup").then((m) => m.SpotifySetup), page);
const FeedSettingsPage = lazyKit(() => import("./features/feed/components/FeedSettingsPage").then((m) => m.FeedSettingsPage), page);
const SearchScreen = lazyKit(() => import("./features/search/components/SearchScreen").then((m) => m.SearchScreen), page);
const ListenScreen = lazyKit(() => import("./features/listen/components/ListenScreen").then((m) => m.ListenScreen), page);
const AdminStats = lazyKit(() => import("./features/admin/components/AdminStats").then((m) => m.AdminStats), page);
const DevicesPage = lazyKit(() => import("./features/auth/components/DevicesPage").then((m) => m.DevicesPage), page);

function SignedInApp({ user, lyricsSources }: { user: User; lyricsSources: string[] }) {
  const { t } = useI18n();
  const { status, error, refresh, saveApp, removeApp } = useSpotifyStatus();
  const spotifyResult = new URLSearchParams(window.location.search).get("spotify");
  // The app was just linked via OAuth, so wait for the new source before opening a stream.
  const { sources, error: sourcesError, refresh: refreshSources, select: selectSource } = useSources(spotifyResult !== "connected");
  // Spotify disconnected. The feed may still be available.
  const refreshAll = useCallback(() => {
    refresh();
    refreshSources();
  }, [refresh, refreshSources]);
  const removeAppAndRefresh = useCallback(async () => {
    await removeApp();
    refreshSources();
  }, [removeApp, refreshSources]);

  // Back from Spotify's consent screen (?spotify=connected): drop the query string.
  useEffect(() => {
    if (spotifyResult === "connected") {
      window.history.replaceState(null, "", "/");
    }
  }, [spotifyResult]);

  // The callback still returns to / with an error query on failed consent.
  const path = window.location.pathname;
  if (path === "/spotify/setup" || (path === "/" && (spotifyResult === "failed" || spotifyResult === "bad-credentials"))) {
    if (error && !status) return <ErrorState message={t.app.backendDown} detail={t.app.retrying} />;
    if (!status) return <LoadingSpinner />;
    return (
      <SpotifySetup
        user={user}
        status={status}
        saveApp={saveApp}
        removeApp={removeAppAndRefresh}
        onDone={() => navigate("/")}
        onUseFeed={() => navigate("/feed")}
      />
    );
  }
  if (path === "/devices") return <DevicesPage />;
  if (sourcesError && !sources) return <ErrorState message={t.app.backendDown} detail={t.app.retrying} />;
  if (!sources) return <LoadingSpinner />;
  if (path === "/feed") {
    return <FeedSettingsPage sources={sources} onSourcesChanged={refreshSources} selectSource={selectSource} />;
  }
  if (sources.effective === null) {
    return (
      <NoPlayerScreen
        user={user}
        lyricsSources={lyricsSources}
        sources={sources}
        selectSource={selectSource}
        spotifyNeedsConnection={!!status?.app_configured && !status.connected}
      />
    );
  }
  return (
    <NowPlayingScreen
      user={user}
      lyricsSources={lyricsSources}
      sources={sources}
      selectSource={selectSource}
      onSpotifyDisconnected={refreshAll}
    />
  );
}

function AccountApp() {
  const { t } = useI18n();
  const { me, error, refresh } = useMe();
  // Stable: the pairing poller restarts whenever this changes.
  const onSignedIn = useCallback(() => {
    window.history.replaceState(null, "", ["/pair", "/link"].includes(window.location.pathname) ? window.location.pathname + window.location.search : "/");
    refresh();
  }, [refresh]);

  let screen;
  // A cached answer keeps the screen while the server is retried (lib/useServerValue);
  // only a device with nothing to show yet says the server can't be reached.
  if (!me) screen = error ? <ErrorState message={t.app.backendDown} detail={t.app.retrying} /> : <LoadingSpinner />;
  else if (window.location.pathname === "/pair") screen = <PairApprove me={me} onSignedIn={onSignedIn} />;
  else if (window.location.pathname === "/link") screen = <LinkApprove me={me} onSignedIn={onSignedIn} />;
  else if (!me.user) screen = <Landing me={me} onSignedIn={onSignedIn} />;
  else {
    const path = window.location.pathname;
    const signedIn = path === "/admin" && me.user.role === "admin" ? <AdminStats />
      // Before the Spotify check: searching works without a linked Spotify app.
      : path === "/search" ? <SearchScreen />
      : path === "/listen" ? <ListenScreen />
      : <SignedInApp user={me.user} lyricsSources={me.lyrics_sources} />;
    screen = <RoomHostProvider key={me.user.id} userId={me.user.id}>{signedIn}</RoomHostProvider>;
  }

  return screen;
}

function RoomEntry({ path }: { path: string }) {
  const [entry, setEntry] = useState(() => ({ id: 0, invite: roomInvite(path) }));
  const lastPath = useRef(path);
  const onInviteRead = useCallback(() => {
    setEntry((current) => current.invite === null ? current : { ...current, invite: null });
  }, []);
  useLayoutEffect(() => {
    const next = roomInvite(path);
    if (next !== null && lastPath.current !== path) {
      setEntry((current) => ({ id: current.id + 1, invite: next }));
    }
    lastPath.current = path;
    // Keep the invite in memory only, even while the lazy screen is loading.
    window.history.replaceState(null, "", "/r");
  }, [path]);
  return (
    <Suspense fallback={<LoadingSpinner />}>
      <RoomGuest key={entry.id} invite={entry.invite} onInviteRead={onInviteRead} />
    </Suspense>
  );
}

function roomInvite(path: string): string | null {
  if (path === "/r" || path === "/r/") return null;
  try {
    return decodeURIComponent(path.slice(3));
  } catch {
    return ""; // malformed invitation, handled like any other invalid code
  }
}

export default function App() {
  useLocation(); // re-render on in-app navigation (lib/nav)
  const path = window.location.pathname;
  let screen;
  if (path === "/r" || path.startsWith("/r/")) screen = <RoomEntry path={path} />;
  else if (path === "/privacy") screen = <Privacy />;
  else screen = <AccountApp />;

  return (
    <AppFrame>
      <Suspense fallback={<LoadingSpinner />}>{screen}</Suspense>
    </AppFrame>
  );
}
