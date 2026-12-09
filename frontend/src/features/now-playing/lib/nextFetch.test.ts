import { describe, expect, it } from "vitest";
import type { ClientNowPlaying } from "../types";
import { approachAction, approaching, effectiveKind, formatCountdown, islandStatus, planOf, remainingMs } from "./nextFetch";

const snap = (over: Partial<ClientNowPlaying>): ClientNowPlaying => ({
  is_playing: true,
  track_id: "feed:x",
  name: "n",
  artist: "a",
  album_art_url: null,
  duration_ms: 200_000,
  progress_ms: 0,
  fetched_at: 0,
  source: "feed",
  notice: null,
  next_fetch_in_ms: null,
  next_fetch_reason: null,
  receivedAtPerf: 1_000,
  ...over,
});

describe("islandStatus", () => {
  it("is nothing for Spotify", () => {
    expect(islandStatus(snap({ source: "spotify", next_fetch_reason: "track_ending", next_fetch_in_ms: 5 })).kind).toBe("none");
  });
  it("maps the plan's reasons", () => {
    const kind = (r: ClientNowPlaying["next_fetch_reason"]) => islandStatus(snap({ next_fetch_reason: r, next_fetch_in_ms: 1 })).kind;
    expect(kind("track_ending")).toBe("count");
    expect(kind("skip_check")).toBe("count");
    expect(kind("paused_check")).toBe("count");
    expect(kind("opened")).toBe("refreshing");
    expect(kind("refresh")).toBe("refreshing");
    expect(kind("retry")).toBe("retry");
    expect(kind("paused")).toBe("paused");
    expect(kind("hourly")).toBe("hourly");
    expect(kind("monthly")).toBe("monthly");
    expect(kind(null)).toBe("none");
  });
  it("shows the receiver's own limit over a plan, but this app's limits first", () => {
    expect(islandStatus(snap({ notice: "receiver_hourly", next_fetch_reason: "track_ending", next_fetch_in_ms: 1 })).kind).toBe("receiver_hourly");
    expect(islandStatus(snap({ notice: "receiver_monthly", next_fetch_reason: "monthly" })).kind).toBe("monthly");
  });
});

describe("countdown on the device clock", () => {
  const st = islandStatus(snap({ next_fetch_reason: "track_ending", next_fetch_in_ms: 102_000, receivedAtPerf: 5_000 }));
  it("counts from receipt, not from any wall clock", () => {
    expect(remainingMs(st, 5_000)).toBe(102_000);
    expect(remainingMs(st, 65_000)).toBe(42_000);
  });
  it("turns into refreshing when it runs out", () => {
    expect(effectiveKind(st, 106_999)).toBe("count");
    expect(effectiveKind(st, 107_000)).toBe("refreshing");
  });
  it("formats m:ss, rounded up", () => {
    expect(formatCountdown(102_000)).toBe("1:42");
    expect(formatCountdown(101_001)).toBe("1:42");
    expect(formatCountdown(0)).toBe("0:00");
    expect(formatCountdown(-5)).toBe("0:00");
  });
});

describe("approach: the pill opens for the last 10 s before a planned fetch", () => {
  const at = (reason: ClientNowPlaying["next_fetch_reason"], over: Partial<ClientNowPlaying> = {}) =>
    islandStatus(snap({ next_fetch_reason: reason, next_fetch_in_ms: 60_000, receivedAtPerf: 0, ...over }));
  const closed = { open: false, approachOpen: false, dismissed: null };

  it("opens at 10 s for track_ending, refresh, retry and paused_check", () => {
    for (const r of ["track_ending", "refresh", "retry", "paused_check"] as const) {
      expect(approachAction(at(r), 49_999, closed)).toBe(null);
      expect(approachAction(at(r), 50_000, closed)).toBe("open");
    }
  });
  it("never for skip_check, and not while a limit or the receiver's own limit holds", () => {
    expect(approaching(at("skip_check"), 55_000)).toBe(false);
    expect(approaching(at("paused"), 55_000)).toBe(false);
    expect(approaching(at("hourly"), 55_000)).toBe(false);
    expect(approaching(at("track_ending", { notice: "receiver_hourly" }), 55_000)).toBe(false);
    expect(approaching(at("track_ending", { source: "spotify" }), 55_000)).toBe(false);
  });
  it("stays through 'Refreshing…' while waiting for the answer, then gives up", () => {
    expect(approaching(at("track_ending"), 70_000)).toBe(true);
    expect(approaching(at("track_ending"), 75_000)).toBe(false);
  });
  it("does nothing when already open, and closes an approach pill whose plan moved away", () => {
    expect(approachAction(at("track_ending"), 55_000, { ...closed, open: true })).toBe(null);
    const moved = at("track_ending", { next_fetch_in_ms: 90_000 });
    expect(approachAction(moved, 55_000, { open: true, approachOpen: true, dismissed: null })).toBe("close");
    // moved but still ≤10 s: stays
    const nudged = at("track_ending", { next_fetch_in_ms: 63_000 });
    expect(approachAction(nudged, 55_000, { open: true, approachOpen: true, dismissed: null })).toBe(null);
    // a pill open for another reason (after a fetch) is left alone
    expect(approachAction(moved, 55_000, { open: true, approachOpen: false, dismissed: null })).toBe(null);
  });
  it("doesn't pop again for a plan the pill was just tapped closed on", () => {
    const st = at("track_ending");
    const plan = planOf(st);
    // tapped closed during the approach
    expect(approachAction(st, 56_000, { ...closed, dismissed: { plan, atPerf: 51_000 } })).toBe(null);
    // tapped closed within the 10 s before it began
    expect(approachAction(st, 50_000, { ...closed, dismissed: { plan, atPerf: 41_000 } })).toBe(null);
    // longer ago: pops
    expect(approachAction(st, 50_000, { ...closed, dismissed: { plan, atPerf: 39_000 } })).toBe("open");
    // a later snapshot repeating the plan (in_ms re-measured) is the same plan
    const again = at("track_ending", { next_fetch_in_ms: 20_400, receivedAtPerf: 40_000 });
    expect(approachAction(again, 52_000, { ...closed, dismissed: { plan, atPerf: 51_000 } })).toBe(null);
    // a different plan (the retry after it) pops
    const retry = at("retry", { next_fetch_in_ms: 30_000, receivedAtPerf: 75_000 });
    expect(approachAction(retry, 96_000, { ...closed, dismissed: { plan, atPerf: 51_000 } })).toBe("open");
  });
});
