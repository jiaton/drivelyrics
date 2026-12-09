import { useEffect, useRef, useState } from "react";
import { api } from "../../../lib/api";
import { clearCache } from "../../../lib/cache";
import type { Me } from "../../auth/types";
import type { ClientNowPlaying, NowPlaying } from "../types";
import type { Sources } from "./useSources";

export type StreamStatus = "connecting" | "open" | "error";

/**
 * Server state via SSE, not TanStack Query — the backend runs one Spotify poller per
 * user and pushes the latest snapshot to each of their open screens, so there is no per-client
 * request/response to cache; a query-library wrapper here would just be a thin shell
 * around EventSource for no real benefit. EventSource also already retries dropped
 * connections on its own, which matters on a car's cellular link.
 */
export function useNowPlayingStream(effectiveSource: Sources["effective"], onDisconnected: () => void) {
  const [nowPlaying, setNowPlaying] = useState<ClientNowPlaying | null>(null);
  const [status, setStatus] = useState<StreamStatus>("connecting");
  const latestRef = useRef<ClientNowPlaying | null>(null);
  const [attempt, setAttempt] = useState(0);
  // Across reconnects: once a stream has been open, an error means "lost" (red dot).
  const everOpenedRef = useRef(false);

  useEffect(() => {
    const source = new EventSource("/api/now-playing/stream");
    let cancelled = false; // unmounted, replaced by a new stream, or Spotify unlinked
    let checking = false;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;

    source.addEventListener("open", () => {
      everOpenedRef.current = true;
      setStatus("open");
    });

    // EventSource retries dropped connections itself, but gives up for good on a non-200
    // answer (signed out elsewhere → 401, backend restarting → 502). Then ask /me: signed
    // out → reload to the sign-in screen; anything else (signed in, or /me unreachable
    // too) → open a new stream. Never a blind reload: offline, that would leave the
    // browser's own error page instead of this screen.
    const checkAndReconnect = () => {
      clearTimeout(retryTimer);
      if (cancelled || checking) return;
      checking = true;
      api<Me>("/api/auth/me")
        .then((me) => {
          if (cancelled) return;
          if (me.user) setAttempt((n) => n + 1);
          else {
            clearCache();
            window.location.reload();
          }
        })
        .catch(() => !cancelled && setAttempt((n) => n + 1));
    };

    // The browser says it's back online: don't wait out EventSource's own retry delay.
    const onOnline = () => {
      if (cancelled || source.readyState === EventSource.OPEN) return;
      if (source.readyState === EventSource.CLOSED) checkAndReconnect();
      else {
        source.close();
        setAttempt((n) => n + 1);
      }
    };
    window.addEventListener("online", onOnline);

    source.addEventListener("error", () => {
      // Before the first connection this is a car whose network isn't up yet: still
      // "connecting", not "lost" (owner, 2026-11-25).
      setStatus(everOpenedRef.current ? "error" : "connecting");
      if (source.readyState === EventSource.CLOSED && retryTimer === undefined) {
        retryTimer = setTimeout(checkAndReconnect, 5_000);
      }
    });
    // The server dropped the Spotify link (access revoked, app secret changed): stop
    // reconnecting and let the app pick a screen from the remaining sources.
    source.addEventListener("spotify-disconnected", () => {
      cancelled = true;
      source.close();
      onDisconnected();
    });
    source.addEventListener("now-playing", (event) => {
      const data = JSON.parse((event as MessageEvent).data) as NowPlaying;
      const withClientClock: ClientNowPlaying = { ...data, receivedAtPerf: performance.now() };
      latestRef.current = withClientClock;
      setNowPlaying(withClientClock);
    });

    return () => {
      cancelled = true;
      clearTimeout(retryTimer);
      window.removeEventListener("online", onOnline);
      source.close();
    };
    // After a Spotify disconnect the effect must run again if the feed takes over.
  }, [effectiveSource, onDisconnected, attempt]);

  return { nowPlaying, status, latestRef };
}
