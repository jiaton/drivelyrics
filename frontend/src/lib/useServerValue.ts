import { useCallback, useEffect, useRef, useState } from "react";
import { readCache, writeCache } from "./cache";
import { retryLoad } from "./retry";

/**
 * GET `path` until it answers (lib/retry). `cacheKey`: start from this device's last
 * answer (see lib/cache) and store each new one. `error` is set only after failing for
 * QUIET_MS (or at once for a non-retryable answer); retrying goes on, and a success
 * clears it. Screens show an error only when they have no value to show.
 * Set useCachedValue to false to wait for a fresh answer while still updating the cache.
 */
export function useServerValue<T>(path: string, cacheKey?: string, useCachedValue = true) {
  const [value, setValue] = useState<T | null>(() => (cacheKey && useCachedValue ? readCache<T>(cacheKey) : null));
  const [error, setError] = useState<string | null>(null);
  const stopRef = useRef<() => void>(() => {});

  const refresh = useCallback(() => {
    stopRef.current();
    stopRef.current = retryLoad<T>(path, {}, {
      onValue: (body) => {
        setValue(body);
        setError(null);
        if (cacheKey) writeCache(cacheKey, body);
      },
      onError: (err) => setError(err.message),
    });
  }, [path, cacheKey]);

  useEffect(() => {
    refresh();
    return () => stopRef.current();
  }, [refresh]);

  /** A newer answer from elsewhere (e.g. a PUT's response): show it, cache it, and drop
   *  any load still running so an older answer can't land on top of it. */
  const replace = useCallback(
    (next: T) => {
      stopRef.current();
      setValue(next);
      setError(null);
      if (cacheKey) writeCache(cacheKey, next);
    },
    [cacheKey],
  );

  return { value, setValue: replace, error, refresh };
}
