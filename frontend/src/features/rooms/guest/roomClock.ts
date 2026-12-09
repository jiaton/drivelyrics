import type { Snapshot } from "./roomApi";

export type TimeSample = { sent: number; received: number; server: number };

export function estimateOffset(samples: TimeSample[]) {
  const best = samples.reduce<TimeSample | null>((best, sample) => {
    if (!best || sample.received - sample.sent < best.received - best.sent) return sample;
    return best;
  }, null);
  return best === null ? null : best.server - (best.sent + best.received) / 2;
}

export function roomPosition(snapshot: Snapshot | null, serverNow: number | null, guestOffset: number): number | null {
  const anchor = snapshot?.anchor;
  if (!anchor || snapshot.availability === "ended") return null;
  const elapsed = anchor.playing && serverNow !== null
    ? Math.max(0, Math.min(serverNow, anchor.valid_until_ms) - anchor.at_ms)
    : 0;
  return Math.max(0, Math.min(
    snapshot.track?.duration_ms ?? Infinity,
    anchor.position_ms + elapsed + snapshot.host_offset_ms + guestOffset,
  ));
}
