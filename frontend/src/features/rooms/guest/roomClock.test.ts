import { describe, expect, it } from "vitest";
import type { Snapshot } from "./roomApi";
import { estimateOffset, roomPosition } from "./roomClock";

const snapshot: Snapshot = {
  revision: 1, epoch: 1, mode: "search", availability: "ready", viewer_count: 1,
  alias: null, lyrics_revision: 2, host_offset_ms: 500,
  track: { id: "fixture", title: "Example", artist: "Fixture", duration_ms: 8_000 },
  anchor: { position_ms: 2_000, at_ms: 100_000, playing: true, valid_until_ms: 105_000 },
};

describe("guest clock", () => {
  it("uses the fastest midpoint sample on the monotonic clock", () => {
    expect(estimateOffset([
      { sent: 200, received: 300, server: 100_500 },
      { sent: 310, received: 330, server: 100_600 },
      { sent: 340, received: 420, server: 100_900 },
    ])).toBe(100_280);
    expect(estimateOffset([])).toBeNull();
  });

  it("applies the host baseline and guest adjustment once", () => {
    expect(roomPosition(snapshot, 101_000, 250)).toBe(3_750);
    expect(roomPosition({ ...snapshot, host_offset_ms: -500 }, 101_000, 250)).toBe(2_750);
    expect(roomPosition({ ...snapshot, host_offset_ms: -500 }, 101_000, 0)).toBe(2_500);
  });

  it("bounds extrapolation, negative starts and the track duration", () => {
    expect(roomPosition(snapshot, 900_000, 250)).toBe(7_750);
    expect(roomPosition(snapshot, 900_000, 1_000)).toBe(8_000);
    expect(roomPosition(snapshot, 99_000, -3_000)).toBe(0);
    expect(roomPosition(snapshot, null, 250)).toBe(2_750);
  });

  it("does not extrapolate pauses or display a terminal anchor", () => {
    const anchor = { position_ms: 2_000, at_ms: 100_000, playing: false, valid_until_ms: 105_000 };
    expect(roomPosition({ ...snapshot, anchor }, 101_000, 250)).toBe(2_750);
    expect(roomPosition({ ...snapshot, availability: "ended" }, 101_000, 250)).toBeNull();
  });
});
