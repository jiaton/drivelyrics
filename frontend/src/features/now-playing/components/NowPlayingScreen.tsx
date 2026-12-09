import { Suspense, useCallback, useMemo, useState } from "react";
import { useNowPlayingStream } from "../api/useNowPlayingStream";
import { toLyricsData, useLyrics } from "../api/useLyrics";
import { api, ApiError } from "../../../lib/api";
import { feedApi } from "../../feed/api/feedApi";
import type { Sources, SourceName } from "../api/useSources";
import { navigate } from "../../../lib/nav";
import { useWakeLock } from "../hooks/useWakeLock";
import { LyricsView } from "./LyricsView";
import { RefreshIsland } from "./RefreshIsland";
import { LyricsHeaderActions, LyricsSettings } from "./LyricsHeaderActions";
import { SourceGlyph } from "./SourceGlyph";
import { SyncOffsetControl } from "./SyncOffsetControl";
import { LoadingSpinner } from "../../../components/ui/LoadingSpinner";
import { Button } from "../../../components/ui/Button";
import { usePreferences } from "../../preferences/api/usePreferences";
import type { User } from "../../auth/types";
import type { LyricsPayload, TrackRef } from "../types";
import { useI18n } from "../../../i18n";
import { lazyKit } from "../../../components/ui/lazyKit";
import { LiveRoomButton } from "../../rooms/host/LiveRoomButton";
import { useRoomPresentation } from "../../rooms/host/RoomHostProvider";
import { lyricsIdentity, type LocalPresentation } from "../../rooms/host/hostApi";
import "./NowPlayingScreen.css";

// Kit picker: loaded on first open, so this screen's chunk carries no UI kit.
const LyricsPicker = lazyKit(() => import("./LyricsPicker").then((m) => m.LyricsPicker));

const headerButton: React.CSSProperties = {
  background: "none",
  border: "none",
  color: "var(--color-fg-dim)",
  cursor: "pointer",
  flexShrink: 0,
  fontFamily: "inherit",
};

export function NowPlayingScreen({
  user,
  lyricsSources,
  sources,
  selectSource,
  onSpotifyDisconnected,
}: {
  user: User;
  lyricsSources: string[];
  sources: Sources;
  selectSource: (source: SourceName) => Promise<void>;
  onSpotifyDisconnected: () => void;
}) {
  const { t } = useI18n();
  const { nowPlaying, status, latestRef } = useNowPlayingStream(sources.effective, onSpotifyDisconnected);
  const trackId = nowPlaying?.track_id ?? null;
  // One object per track, so hooks keyed on it don't refire on every SSE tick.
  const track = useMemo<TrackRef | null>(
    () =>
      trackId && nowPlaying?.name && nowPlaying.artist
        ? { trackId, title: nowPlaying.name, artist: nowPlaying.artist, durationMs: nowPlaying.duration_ms }
        : null,
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [trackId],
  );
  const { preferences, saved, updatePreferences } = usePreferences();
  // What decides the server's source order for this user (backend: source_order), as
  // the server last confirmed it — see usePreferences.
  const sourceKey = !saved ? "" : saved.lyrics_source === "auto" ? `auto:${saved.show_translation}` : saved.lyrics_source;
  const { lines, translationLines, romanizationLines, cantonese, synced, source: shownSource, songId, loading, error, replace, resolved } = useLyrics(saved ? track : null, sourceKey);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const { effective } = sources;
  const renderedTrackId = resolved && !loading && !error && nowPlaying?.source === effective ? trackId : null;
  const presentation = useMemo<LocalPresentation | undefined>(() => effective ? {
    mode: "live",
    source: effective,
    ...(renderedTrackId && { lyrics: { track_id: renderedTrackId, identity: lyricsIdentity(shownSource, songId) } }),
  } : undefined, [effective, renderedTrackId, shownSource, songId]);
  useRoomPresentation(presentation);

  // The reader's vote on whether this track is Cantonese (theirs to decide, one vote for others).
  const setCantonese = (value: boolean) => {
    if (!track) return;
    api<LyricsPayload>("/api/lyrics/cantonese", {
      method: "PUT",
      json: { track_id: track.trackId, title: track.title, artist: track.artist, duration_ms: track.durationMs, cantonese: value },
    })
      .then((body) => replace(track.trackId, toLyricsData(body)))
      .catch(() => undefined); // the toggle just stays as it was
  };

  // The feed only updates when asked: refresh after skipping tracks (debounced server-side).
  // Resolves null when asked, or with why it was refused (the refresh pill shows it).
  const refreshFeed = (confirmOverBudget = false): Promise<string | null> =>
    feedApi
      .refresh(confirmOverBudget)
      .then(() => null)
      .catch((err: Error) => {
        if (err instanceof ApiError && err.status === 409 && !confirmOverBudget) {
          return window.confirm(t.app.refreshBudgetConfirm) ? refreshFeed(true) : null;
        }
        return err instanceof ApiError && err.message === "hourly" ? t.app.refreshHourly : t.app.refreshTooSoon;
      });

  // The on-screen timing control: applied at once, saved once the taps stop.
  const setSyncOffset = useCallback((ms: number) => updatePreferences({ sync_offset_ms: ms }, { debounceMs: 600 }), [updatePreferences]);

  useWakeLock(preferences.keep_screen_awake && !!nowPlaying?.is_playing);

  // No full-screen wait for the first snapshot: the header and its buttons are usable at
  // once, and only the lyrics area says it's connecting (a car's network can take seconds).
  const showAlbumArt = preferences.show_album_art && !!nowPlaying?.album_art_url;
  const source = nowPlaying?.source ?? sources.effective ?? "spotify";
  const isFeed = source === "feed";
  const refreshButton = isFeed ? <RefreshIsland nowPlaying={nowPlaying} onRefresh={() => refreshFeed()} /> : null;

  return (
    <div className="now-playing-screen">
      {showAlbumArt ? (
        <div className="album-art-backdrop" style={{ backgroundImage: `url(${nowPlaying?.album_art_url})` }} />
      ) : null}

      <div className="now-playing-content">
        {/* Laid out in NowPlayingScreen.css (.np-header): one line on car widths, title
            over artist on phones, switched by a media query, not by JS. */}
        <header className="np-header">
          <SourceGlyph source={source} status={status} />
          {showAlbumArt ? <img className="np-art" src={nowPlaying?.album_art_url ?? ""} alt="" width={28} height={28} /> : null}
          <span className={`np-now${status === "error" ? " lost" : ""}`}>
            {nowPlaying?.track_id ? (
              <>
                <span className="np-now-title">{nowPlaying.name}</span>
                <span className="np-now-sep"> — </span>
                <span className="np-now-artist">
                  {status === "error" ? <span className="np-now-state">{t.app.reconnecting} · </span> : null}
                  {nowPlaying.artist ?? ""}
                </span>
              </>
            ) : status !== "open" ? (
              <span className="np-now-state">{status === "error" ? t.app.reconnecting : t.app.connecting}</span>
            ) : null}
          </span>
          {refreshButton}
          {track && lines.length > 0 ? (
            <button onClick={() => setPickerOpen(true)} style={{ ...headerButton, fontSize: "0.85rem" }}>
              {t.app.wrongLyrics}
            </button>
          ) : null}
          {/* Untimed lyrics have no timing to nudge. */}
          {track && lines.length > 0 && synced ? <SyncOffsetControl value={preferences.sync_offset_ms} onChange={setSyncOffset} /> : null}
          <LyricsHeaderActions onOpenSettings={() => setSettingsOpen(true)} />
          <LiveRoomButton />
        </header>

        <div style={{ flex: 1, minHeight: 0 }}>
          {!nowPlaying ? (
            <div style={{ display: "flex", height: "100%", alignItems: "center", justifyContent: "center", color: "var(--color-fg-dim)", fontSize: "1rem" }}>
              {t.app.connecting}
            </div>
          ) : !nowPlaying.track_id ? (
            <div style={{ display: "flex", flexDirection: "column", gap: "1.25rem", height: "100%", alignItems: "center", justifyContent: "center", color: "var(--color-fg-dim)", fontSize: "var(--font-size-inactive)" }}>
              {isFeed ? t.app.nothingPlayingFeed : t.app.nothingPlaying}
              <div style={{ display: "flex", gap: "0.75rem", flexWrap: "wrap", justifyContent: "center" }}>
                <Button variant="secondary" onClick={() => navigate("/search")}>
                  {t.app.openSearch}
                </Button>
                <Button variant="secondary" onClick={() => navigate("/listen")}>
                  {t.app.openListen}
                </Button>
              </div>
            </div>
          ) : loading && lines.length === 0 ? (
            <LoadingSpinner />
          ) : error ? (
            <div style={{ display: "flex", height: "100%", alignItems: "center", justifyContent: "center", color: "var(--color-error)" }}>
              {t.app.lyricsFailed}
            </div>
          ) : lines.length === 0 ? (
            <div style={{ display: "flex", flexDirection: "column", gap: "1.25rem", height: "100%", alignItems: "center", justifyContent: "center", color: "var(--color-fg-dim)", fontSize: "var(--font-size-inactive)" }}>
              {t.app.noLyrics}
              <Button variant="secondary" onClick={() => setPickerOpen(true)}>
                {t.app.searchLyrics}
              </Button>
            </div>
          ) : (
            // Untimed lyrics (picked by hand): static like search's, scrolled by hand.
            <div style={{ display: "flex", flexDirection: "column", height: "100%" }}>
              <div style={{ flex: 1, minHeight: 0 }}>
                <LyricsView
                  lines={lines}
                  translationLines={translationLines}
                  showTranslation={preferences.show_translation}
                  romanizationLines={romanizationLines}
                  showJyutping={preferences.show_jyutping}
                  syncOffsetMs={preferences.sync_offset_ms}
                  nowPlayingRef={synced ? latestRef : undefined}
                />
              </div>
              {!synced ? <div className="no-timing-note">{t.app.noTiming}</div> : null}
            </div>
          )}
        </div>
      </div>

      <Suspense fallback={null}>
      {settingsOpen ? (
        <LyricsSettings
          user={user}
          lyricsSources={lyricsSources}
          preferences={preferences}
          cantonese={track && lines.length > 0 ? { value: cantonese, onChange: setCantonese } : null}
          sources={sources}
          onSelectSource={(source) => selectSource(source).catch(() => undefined)}
          onChange={updatePreferences}
          onClose={() => setSettingsOpen(false)}
        />
      ) : null}
      {pickerOpen && track ? (
        <LyricsPicker
          track={track}
          shownSource={lines.length > 0 ? shownSource : ""}
          clock={{ nowPlayingRef: latestRef, syncOffsetMs: preferences.sync_offset_ms }}
          onChosen={(data) => {
            replace(track.trackId, data);
            setPickerOpen(false);
          }}
          onClose={() => setPickerOpen(false)}
        />
      ) : null}
      </Suspense>
    </div>
  );
}
