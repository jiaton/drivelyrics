import { Suspense, useEffect, useState, type ReactNode } from "react";
import { useI18n } from "../../../i18n";
import { navigate } from "../../../lib/nav";
import type { User } from "../../auth/types";
import { usePreferences } from "../../preferences/api/usePreferences";
import type { Sources, SourceName } from "../api/useSources";
import { LyricsHeaderActions, LyricsSettings, ListenIcon, SearchIcon } from "./LyricsHeaderActions";
import { SourceMark } from "./SourceGlyph";
import { LiveRoomButton } from "../../rooms/host/LiveRoomButton";
import { useRoomController } from "../../rooms/host/RoomHostProvider";
import "./NoPlayerScreen.css";

function PlayerIcon({ source }: { source: SourceName }) {
  return (
    <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <SourceMark source={source} />
    </svg>
  );
}

function ActionRow({ to, icon, title, detail, badge }: {
  to: string;
  icon: ReactNode;
  title: string;
  detail: string;
  badge?: string;
}) {
  return (
    <button type="button" className="no-player-row" onClick={() => navigate(to)}>
      <span className="no-player-icon">{icon}</span>
      <span className="no-player-copy">
        <span className="no-player-row-title">
          {title}
          {badge ? <span className="no-player-badge">{badge}</span> : null}
        </span>
        <span className="no-player-detail">{detail}</span>
      </span>
      <svg className="no-player-chevron" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
        <path d="m9 6 6 6-6 6" />
      </svg>
    </button>
  );
}

export function NoPlayerScreen({ user, lyricsSources, sources, selectSource, spotifyNeedsConnection }: {
  user: User;
  lyricsSources: string[];
  sources: Sources;
  selectSource: (source: SourceName) => Promise<void>;
  spotifyNeedsConnection: boolean;
}) {
  const { t } = useI18n();
  const copy = t.app.noPlayer;
  const [settingsOpen, setSettingsOpen] = useState(false);
  const { preferences, updatePreferences } = usePreferences();
  const controller = useRoomController();
  useEffect(() => controller?.emptyHome(), [controller]);

  return (
    <div className="now-playing-screen">
      <div className="now-playing-content">
        <header className="np-header">
          <svg className="src-glyph" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
            <path d="M9 3v4m6-4v4M6 7h12v4a6 6 0 0 1-12 0V7Zm6 10v3" />
          </svg>
          <span className="np-now">{copy.status}</span>
          <LyricsHeaderActions onOpenSettings={() => setSettingsOpen(true)} />
          <LiveRoomButton />
        </header>

        <main className="no-player-scroll">
          <div className="no-player-column">
            {spotifyNeedsConnection ? (
              <div className="no-player-reconnect">
                <span className="no-player-icon"><PlayerIcon source="spotify" /></span>
                <div className="no-player-copy">
                  <h1>{copy.spotifyDisconnected}</h1>
                  <span className="no-player-detail">{copy.reconnectDetail}</span>
                </div>
                <button type="button" onClick={() => navigate("/spotify/setup")}>{copy.reconnect}</button>
              </div>
            ) : (
              <div className="no-player-intro">
                <h1>{copy.title}</h1>
                <p>{copy.intro}</p>
              </div>
            )}
            <section className="no-player-group">
              <h2>{copy.ready}</h2>
              <ActionRow to="/search" icon={<SearchIcon size={22} />} title={t.app.openSearch} detail={copy.searchDetail} />
              <ActionRow to="/listen" icon={<ListenIcon size={22} />} title={copy.listenTitle} detail={copy.listenDetail} badge={copy.audD} />
            </section>
            <section className="no-player-group">
              <h2>{copy.connect}</h2>
              {!spotifyNeedsConnection ? (
                <ActionRow to="/spotify/setup" icon={<PlayerIcon source="spotify" />} title="Spotify" detail={copy.spotifyDetail} badge={copy.premium} />
              ) : null}
              <ActionRow to="/feed" icon={<PlayerIcon source="feed" />} title={copy.feed} detail={copy.feedDetail} />
            </section>
          </div>
        </main>
      </div>

      <Suspense fallback={null}>
        {settingsOpen ? (
          <LyricsSettings
            user={user}
            lyricsSources={lyricsSources}
            preferences={preferences}
            cantonese={null}
            sources={sources}
            onSelectSource={(source) => selectSource(source).catch(() => undefined)}
            onChange={updatePreferences}
            onClose={() => setSettingsOpen(false)}
          />
        ) : null}
      </Suspense>
    </div>
  );
}
