import { api, ApiError } from "../../../lib/api";
import { toLyricsData, type LyricsData } from "../../now-playing/api/useLyrics";
import type { LyricsPayload } from "../../now-playing/types";
import type { SearchHit } from "../types";

// Per page load, so stepping back and forth through the search history (results → song
// → results) doesn't ask again — the server allows one search a second. A failed
// request isn't kept: asking again should retry.
const MAX_ENTRIES = 30;
const searches = new Map<string, Promise<SearchHit[]>>();
const songs = new Map<string, Promise<LyricsData>>();

function remember<T>(cache: Map<string, Promise<T>>, key: string, load: () => Promise<T>): Promise<T> {
  const hit = cache.get(key);
  if (hit) return hit;
  const promise = load();
  promise.catch(() => cache.delete(key));
  if (cache.size >= MAX_ENTRIES) cache.delete(cache.keys().next().value!);
  cache.set(key, promise);
  return promise;
}

/** One retry a second later on a 429: the server allows one search and two song fetches a second. */
async function once429<T>(get: () => Promise<T>): Promise<T> {
  try {
    return await get();
  } catch (err) {
    if (!(err instanceof ApiError && err.status === 429)) throw err;
    await new Promise((resolve) => setTimeout(resolve, 1100));
    return get();
  }
}

export function searchSongs(query: string): Promise<SearchHit[]> {
  return remember(searches, query, async () =>
    (await once429(() => api<{ results: SearchHit[] }>(`/api/lyrics/search?${new URLSearchParams({ q: query })}`))).results,
  );
}

/** One result's lyrics. Shared by the results' preview and the opened song, so opening a previewed song asks nothing. */
export function fetchSong(source: string, songId: string): Promise<LyricsData> {
  return remember(songs, `${source}:${songId}`, async () =>
    toLyricsData(await once429(() => api<LyricsPayload>(`/api/lyrics/song?${new URLSearchParams({ source, song_id: songId })}`))),
  );
}
