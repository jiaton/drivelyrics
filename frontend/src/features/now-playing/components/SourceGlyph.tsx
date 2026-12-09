import { useI18n } from "../../../i18n";
import type { StreamStatus } from "../api/useNowPlayingStream";

export function SourceMark({ source }: { source: string }) {
  return source === "feed" ? (
    <g className="src-body">
      <circle cx="12" cy="12" r="1.6" fill="currentColor" stroke="none" />
      <g className="src-wave">
        <path d="M8.6 8.6a4.8 4.8 0 0 0 0 6.8" />
        <path d="M15.4 8.6a4.8 4.8 0 0 1 0 6.8" />
      </g>
      <g className="src-wave src-wave-2">
        <path d="M5.6 5.6a9 9 0 0 0 0 12.8" />
        <path d="M18.4 5.6a9 9 0 0 1 0 12.8" />
      </g>
    </g>
  ) : (
    <g className="src-body">
      <g className="src-wave">
        <path d="M9 17.5V5.5l10-2v12" />
        <circle cx="6.5" cy="17.5" r="2.5" />
        <circle cx="16.5" cy="15.5" r="2.5" />
      </g>
    </g>
  );
}

/**
 * Where "now playing" comes from, and whether its stream is up, in one glyph (it replaced a
 * status dot and a "Feed" chip, owner 2026-11-27): a broadcast mark for the feed, a plain
 * music note for Spotify (no third-party logo). Live = accent green; connecting = grey, its
 * waves fading in and out (opacity keyframes only, NowPlayingScreen.css); lost = red and
 * struck through (a bg-coloured gap line under the red one, so the strike reads on the
 * album-art backdrop too). Same 24-unit grid and 2.2 stroke as the header's other icons.
 */
export function SourceGlyph({ source, status }: { source: string; status: StreamStatus }) {
  const { t } = useI18n();
  const state = status === "open" ? "live" : status === "connecting" ? "connecting" : "lost";
  const label = `${t.app.sourceLabels[source] ?? source} · ${t.app.streamState[state]}`;
  return (
    <svg className={`src-glyph ${state}`} width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" role="img" aria-label={label}>
      <title>{label}</title>
      <SourceMark source={source} />
      {state === "lost" ? (
        <g>
          <path d="M3.5 3.5l17 17" stroke="var(--color-bg)" strokeWidth="5.5" />
          <path d="M3.5 3.5l17 17" />
        </g>
      ) : null}
    </svg>
  );
}
