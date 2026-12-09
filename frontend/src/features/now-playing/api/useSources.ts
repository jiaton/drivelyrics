import { useCallback } from "react";
import { api } from "../../../lib/api";
import { useServerValue } from "../../../lib/useServerValue";
import type { Schema } from "../../../lib/schema";

export type Sources = Schema<"SourcesResponse">;
export type SourceName = Sources["selected"];

/** Where the user's screens get "now playing" from: their Spotify app or the feed. */
export function useSources(useCachedValue = true) {
  const { value: sources, setValue: setSources, error, refresh } = useServerValue<Sources>("/api/now-playing/sources", "sources", useCachedValue);

  const select = useCallback(async (source: SourceName) => {
    const body = await api<Sources>("/api/now-playing/source", { method: "PUT", json: { source } });
    setSources(body);
  }, [setSources]);

  return { sources, error, refresh, select };
}
