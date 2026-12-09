import { useEffect, useState } from "react";
import { api } from "../../../lib/api";
import { retryable, retryLoad } from "../../../lib/retry";
import type { PairStart } from "../types";

const POLL_MS = 2000;

/**
 * The car side of device pairing: get a code + QR, poll until a signed-in phone
 * approves it, then the poll response itself carries this browser's session cookie.
 * A new code is fetched shortly before the old one expires, so a screen left on the
 * sign-in page always shows a working QR.
 */
export function usePairing(onSignedIn: () => void) {
  const [pairing, setPairing] = useState<PairStart | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    let pollTimer: number | undefined;
    let renewTimer: number | undefined;

    let stopStart = () => {};

    // Retried like the other first loads (lib/retry): a car opening on this screen may
    // not have its connection yet, and the QR should appear as soon as it does.
    const start = () => {
      window.clearTimeout(pollTimer);
      window.clearTimeout(renewTimer);
      stopStart();
      stopStart = retryLoad<PairStart>("/api/auth/pair/start", { method: "POST" }, {
        onValue: (p) => {
          setPairing(p);
          setError(null);
          renewTimer = window.setTimeout(start, Math.max(30, p.expires_in - 30) * 1000);
          poll(p.poll_secret);
        },
        onError: (err) => {
          setError(err.message);
          // An answer that isn't retried (a 4xx): start over in a while anyway.
          if (!retryable(err)) renewTimer = window.setTimeout(start, 10_000);
        },
      });
    };

    const poll = (secret: string) => {
      pollTimer = window.setTimeout(() => {
        api<{ status: string }>("/api/auth/pair/poll", { method: "POST", json: { poll_secret: secret } })
          .then(({ status }) => {
            if (cancelled) return;
            if (status === "approved") onSignedIn();
            else if (status === "expired") start();
            else poll(secret);
          })
          .catch(() => !cancelled && poll(secret)); // flaky car connection: keep trying
      }, POLL_MS);
    };

    start();
    return () => {
      cancelled = true;
      stopStart();
      window.clearTimeout(pollTimer);
      window.clearTimeout(renewTimer);
    };
  }, [onSignedIn]);

  return { pairing, error };
}
