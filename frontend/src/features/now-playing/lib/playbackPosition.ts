import { computeActiveIndex } from "./activeIndex";
import type { ClientNowPlaying, LyricLine } from "../types";

export type PlaybackClock = Pick<ClientNowPlaying, "track_id" | "is_playing" | "progress_ms" | "receivedAtPerf">;

export interface PlaybackPosition {
  /** Where the song is (progress plus time since the snapshot arrived while playing), without the offset. */
  progressMs: number;
  /** progressMs plus the reader's sync offset: the time lyrics cues are compared against. */
  lyricsMs: number;
  playing: boolean;
}

/**
 * Where `trackId` is playing now, the lyrics screen's way: progress from the last
 * snapshot, plus `performance.now() − receivedAtPerf` while playing (this device's
 * monotonic clock, never the server's wall clock), plus the sync offset (positive =
 * lines change earlier, as in LyricsView). null when nothing — or another track — plays,
 * or the snapshot has no progress.
 */
export function playbackPosition(np: PlaybackClock | null | undefined, trackId: string, nowPerf: number, syncOffsetMs: number): PlaybackPosition | null {
  if (!np || np.track_id !== trackId || np.progress_ms == null) return null;
  const progressMs = np.is_playing ? np.progress_ms + Math.max(0, nowPerf - np.receivedAtPerf) : np.progress_ms;
  return { progressMs, lyricsMs: progressMs + syncOffsetMs, playing: np.is_playing };
}

/** The line being sung at `position` (-1 before the first cue), or null when it can't be told: untimed lyrics, no position. */
export function lineAt(lines: LyricLine[], synced: boolean, position: PlaybackPosition | null): number | null {
  if (!synced || !position) return null;
  return computeActiveIndex(lines, position.lyricsMs);
}

/** How far past a candidate's last timed line the song must be before the picker says "Lyrics end at …". */
export const LYRICS_END_MARGIN_MS = 20_000;

/** When timed lyrics end (their last cue), or null for untimed or empty ones. */
export function lyricsEnd(lines: LyricLine[], synced: boolean): number | null {
  return synced && lines.length ? lines[lines.length - 1].t : null;
}

/** `endMs` when it is well before where the song is now (that candidate is likely too short), else null. */
export function endsWellBefore(endMs: number | null | undefined, position: PlaybackPosition | null): number | null {
  return endMs != null && position && endMs + LYRICS_END_MARGIN_MS < position.lyricsMs ? endMs : null;
}
