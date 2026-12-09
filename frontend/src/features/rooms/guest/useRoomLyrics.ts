import { useEffect, useState } from "react";
import { RETRY_MS } from "../../../lib/retry";
import type { LyricsPayload } from "../../now-playing/types";
import { readLyrics, RoomError, type Grant } from "./roomApi";

export function useRoomLyrics(revision: number | null, grant: Grant, generation: number, onEnded: () => void) {
  const [result, setResult] = useState<{ revision: number; lyrics: LyricsPayload } | null>(null);
  useEffect(() => {
    if (revision === null || result?.revision === revision) return;
    const controller = new AbortController();
    let attempt = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const load = async () => {
      try {
        const lyrics = await readLyrics(revision, grant, controller.signal);
        if (!controller.signal.aborted) setResult({ revision, lyrics });
      } catch (error) {
        if (controller.signal.aborted) return;
        if (error instanceof RoomError) {
          if (error.status === 410) return onEnded();
          // Superseded revisions and expired grants are resolved by a new snapshot.
          if (error.status !== 429 && error.status < 500) return;
        }
        const backoff = RETRY_MS[Math.min(attempt++, RETRY_MS.length - 1)];
        timer = setTimeout(load, Math.max(backoff, error instanceof RoomError ? error.retryMs : 0));
      }
    };
    void load();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [revision, grant, generation, result, onEnded]);
  return result?.revision === revision ? result.lyrics : null;
}
