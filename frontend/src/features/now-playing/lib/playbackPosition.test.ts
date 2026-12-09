import { describe, expect, it } from "vitest";
import { endsWellBefore, lineAt, lyricsEnd, playbackPosition, type PlaybackClock } from "./playbackPosition";
import type { LyricLine } from "../types";

const lines: LyricLine[] = [
  { t: 10_000, text: "a" },
  { t: 20_000, text: "b" },
  { t: 30_000, text: "c" },
];

const clock = (over: Partial<PlaybackClock> = {}): PlaybackClock => ({
  track_id: "t1",
  is_playing: true,
  progress_ms: 15_000,
  receivedAtPerf: 1_000,
  ...over,
});

describe("playbackPosition", () => {
  it("adds the time since the snapshot arrived while playing", () => {
    expect(playbackPosition(clock(), "t1", 6_000, 0)).toEqual({ progressMs: 20_000, lyricsMs: 20_000, playing: true });
  });

  it("applies the sync offset with LyricsView's sign (positive = earlier)", () => {
    const p = playbackPosition(clock(), "t1", 1_000, 500);
    expect(p?.lyricsMs).toBe(15_500);
    expect(lineAt(lines, true, playbackPosition(clock({ progress_ms: 19_600 }), "t1", 1_000, 500))).toBe(1);
    expect(lineAt(lines, true, playbackPosition(clock({ progress_ms: 20_200 }), "t1", 1_000, -500))).toBe(0);
  });

  it("stays at the paused progress", () => {
    const p = playbackPosition(clock({ is_playing: false }), "t1", 60_000, 0);
    expect(p).toEqual({ progressMs: 15_000, lyricsMs: 15_000, playing: false });
    expect(lineAt(lines, true, p)).toBe(0);
  });

  it("knows nothing without a snapshot, progress or the same track", () => {
    expect(playbackPosition(null, "t1", 0, 0)).toBeNull();
    expect(playbackPosition(clock({ progress_ms: null }), "t1", 0, 0)).toBeNull();
    expect(playbackPosition(clock({ track_id: "other" }), "t1", 0, 0)).toBeNull();
    expect(playbackPosition(clock({ track_id: null }), "t1", 0, 0)).toBeNull();
  });
});

describe("lineAt", () => {
  it("is -1 before the first line and the last line past the end", () => {
    expect(lineAt(lines, true, playbackPosition(clock({ progress_ms: 2_000 }), "t1", 1_000, 0))).toBe(-1);
    expect(lineAt(lines, true, playbackPosition(clock({ progress_ms: 300_000 }), "t1", 1_000, 0))).toBe(2);
  });

  it("can't place untimed lyrics or an unknown position", () => {
    expect(lineAt(lines, false, playbackPosition(clock(), "t1", 1_000, 0))).toBeNull();
    expect(lineAt(lines, true, null)).toBeNull();
  });
});

describe("lyrics end", () => {
  it("is the last cue of timed lyrics only", () => {
    expect(lyricsEnd(lines, true)).toBe(30_000);
    expect(lyricsEnd(lines, false)).toBeNull();
    expect(lyricsEnd([], true)).toBeNull();
  });

  it("is named only when the song is well past it", () => {
    const at = (ms: number) => playbackPosition(clock({ progress_ms: ms, is_playing: false }), "t1", 0, 0);
    expect(endsWellBefore(30_000, at(45_000))).toBeNull();
    expect(endsWellBefore(30_000, at(50_001))).toBe(30_000);
    expect(endsWellBefore(null, at(90_000))).toBeNull();
    expect(endsWellBefore(30_000, null)).toBeNull();
  });
});
