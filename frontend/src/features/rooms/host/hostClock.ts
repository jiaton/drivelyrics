import { api } from "../../../lib/api";
import { TIMEOUT_MS } from "../../../lib/retry";
import type { Schema } from "../../../lib/schema";
import { WAITING, endAt, isPlayable, type LocalPresentation, type Presentation } from "./hostApi";

/** Map the original, unshifted performance clock to the server's clock. */
export class HostClock {
  private sample?: { offset: number; at: number };
  private sampling?: Promise<number>;

  async offset() {
    if (this.sample && performance.now() - this.sample.at < 60_000) return this.sample.offset;
    this.sampling ??= this.calibrate().finally(() => { this.sampling = undefined; });
    return this.sampling;
  }

  private async calibrate() {
    const samples = await Promise.allSettled(Array.from({ length: 3 }, async () => {
      const before = performance.now();
      const { now_ms } = await api<Schema<"RoomTime">>("/api/rooms/time", { signal: AbortSignal.timeout(TIMEOUT_MS) });
      const after = performance.now();
      return { rtt: after - before, offset: now_ms - (before + after) / 2, at: after };
    }));
    const best = samples.flatMap((sample) => sample.status === "fulfilled" ? [sample.value] : [])
      .sort((a, b) => a.rtt - b.rtt)[0];
    if (!best) throw new Error("Room clock unavailable");
    this.sample = best;
    return best.offset;
  }

  async toWire(value: LocalPresentation): Promise<Presentation> {
    if (!("clock" in value)) return value;
    const offset = await this.offset();
    if (!isPlayable(value)) return WAITING;
    return {
      mode: value.mode,
      track: value.track,
      lyrics: value.lyrics,
      anchor: {
        position_ms: Math.round(value.clock.progress_ms ?? 0),
        at_ms: Math.round(value.clock.receivedAtPerf + offset),
        valid_until_ms: Math.round(endAt(value) + offset),
        playing: value.clock.is_playing,
      },
    };
  }
}
