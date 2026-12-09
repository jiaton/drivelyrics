import { useEffect, useRef } from "react";
import { readTime, type Grant } from "./roomApi";
import { estimateOffset, type TimeSample } from "./roomClock";

const RESAMPLE_MS = 60_000;

export function useRoomClock(grant: Grant, connection: number, active: boolean) {
  const offset = useRef<number | null>(null);
  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    let sampling = false;
    const calibrate = async () => {
      if (sampling || controller.signal.aborted) return;
      sampling = true;
      const samples: TimeSample[] = [];
      try {
        for (let i = 0; i < 3; i++) {
          const sent = performance.now();
          const { now_ms } = await readTime(grant, controller.signal);
          samples.push({ sent, received: performance.now(), server: now_ms });
        }
      } catch {
        // Use a sample that answered, or keep the last calibration through a disconnect.
      } finally {
        if (samples.length && !controller.signal.aborted) offset.current = estimateOffset(samples);
        sampling = false;
      }
    };
    const visible = () => {
      if (document.visibilityState === "visible") void calibrate();
    };
    window.addEventListener("pageshow", calibrate);
    document.addEventListener("visibilitychange", visible);
    const timer = setInterval(calibrate, RESAMPLE_MS);
    void calibrate();
    return () => {
      controller.abort();
      window.removeEventListener("pageshow", calibrate);
      document.removeEventListener("visibilitychange", visible);
      clearInterval(timer);
    };
  }, [grant, connection, active]);
  return offset;
}
