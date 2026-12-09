import { api, ApiError } from "./api";

// A car's browser restores the page before its connection is up: the first requests
// fail (or hang) for a few seconds (owner, 2026-11-25: the cached screen said "Could not
// reach the server" right away, and stayed that way). So a first load is retried —
// quickly at first, then every 15 s, and at once when the browser says it's back online
// or the page is shown again — and a failure is only reported once loading has failed
// for QUIET_MS. Every first-load fetch goes through here (useServerValue, lyrics,
// pairing), so there is one behaviour to reason about.
export const RETRY_MS = [1000, 2000, 4000, 8000, 15_000];
export const QUIET_MS = 12_000;
/** A request the network never answers counts as failed after this long. */
export const TIMEOUT_MS = 10_000;

/** Network errors, timeouts and server/tunnel errors are worth retrying; a 4xx is an answer. */
export function retryable(err: unknown): boolean {
  return !(err instanceof ApiError) || err.status >= 500 || err.status === 408 || err.status === 429;
}

export interface RetryHandlers<T> {
  onValue: (value: T) => void;
  /** After QUIET_MS of failures (retrying goes on), or at once for an answer like a 4xx (retrying stops). */
  onError?: (err: Error) => void;
}

/**
 * Request `path` until it answers; returns a function that stops everything (timers,
 * listeners, and any answer still on its way is ignored). A 401 is not retried: `api`
 * has already cleared the cache and sent the page to the sign-in screen.
 */
export function retryLoad<T>(path: string, init: RequestInit & { json?: unknown } = {}, handlers: RetryHandlers<T>): () => void {
  let stopped = false;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let quietTimer: ReturnType<typeof setTimeout> | undefined;
  let inFlight = false;
  let attempt = 0;
  let lastError: Error | null = null;

  const stop = () => {
    stopped = true;
    clearTimeout(retryTimer);
    clearTimeout(quietTimer);
    window.removeEventListener("online", now);
    window.removeEventListener("pageshow", now);
    document.removeEventListener("visibilitychange", onVisible);
  };

  const load = () => {
    inFlight = true;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), TIMEOUT_MS);
    api<T>(path, { ...init, signal: controller.signal })
      .then((body) => {
        if (stopped) return;
        stop();
        handlers.onValue(body);
      })
      .catch((err: Error) => {
        if (stopped) return;
        if (!retryable(err)) {
          stop();
          handlers.onError?.(err);
          return;
        }
        lastError = err;
        // Report once the failures have lasted QUIET_MS, whatever the retry schedule.
        quietTimer ??= setTimeout(() => !stopped && lastError && handlers.onError?.(lastError), QUIET_MS);
        retryTimer = setTimeout(load, RETRY_MS[Math.min(attempt++, RETRY_MS.length - 1)]);
      })
      .finally(() => {
        clearTimeout(timeout);
        inFlight = false;
      });
  };

  // The browser says the connection (or the page) is back: try now instead of waiting
  // out the backoff — unless a request is already on its way.
  function now() {
    if (stopped || inFlight) return;
    clearTimeout(retryTimer);
    load();
  }
  function onVisible() {
    if (document.visibilityState === "visible") now();
  }

  window.addEventListener("online", now);
  window.addEventListener("pageshow", now);
  document.addEventListener("visibilitychange", onVisible);
  load();
  return stop;
}
