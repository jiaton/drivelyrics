import { useEffect, useState } from "react";
import { RETRY_MS } from "../../../lib/retry";
import { readGrant, saveGrant, exchange, joinIssue, normalizeCode, RoomError, type Grant } from "./roomApi";
import { GuestEntry } from "./GuestEntry";
import { GuestLive } from "./GuestLive";

type Issue = "invalid" | "ended" | "throttled" | "unreachable" | "retrying";

export function RoomGuest({ invite, onInviteRead }: { invite: string | null; onInviteRead: () => void }) {
  // `tries`: an unreachable server (a deploy, a dropped connection) is asked again on
  // lib/retry's schedule, with the code kept: a guest from a link or QR can't retype it.
  const [attempt, setAttempt] = useState(() => invite !== null ? { input: invite, tries: 0 } : null);
  const [lastInput, setLastInput] = useState(invite ?? "");
  const [session, setSession] = useState<{ grant: Grant; resumed: boolean } | null>(() => {
    const grant = invite === null ? readGrant() : null;
    return grant ? { grant, resumed: true } : null;
  });
  const [issue, setIssue] = useState<Issue | null>(null);
  const [waitUntil, setWaitUntil] = useState(0);

  useEffect(onInviteRead, [onInviteRead]);

  useEffect(() => {
    if (!attempt) return;
    const controller = new AbortController();
    let retry: ReturnType<typeof setTimeout> | undefined;
    const timer = setTimeout(async () => {
      let again = false;
      const code = normalizeCode(attempt.input);
      saveGrant(null);
      try {
        if (!code) return setIssue("invalid");
        const grant = await exchange(code, controller.signal);
        if (controller.signal.aborted) return;
        if (!grant) return setIssue("ended");
        saveGrant(grant);
        setSession({ grant, resumed: false });
      } catch (error) {
        if (controller.signal.aborted) return;
        const issue = joinIssue(error);
        setIssue(issue);
        if (issue === "throttled") {
          setWaitUntil(performance.now() + Math.max(1000, error instanceof RoomError ? error.retryMs : 0));
        } else if (issue === "retrying") {
          // Not reached, or the server is starting (a deploy): keep trying.
          again = true;
          retry = setTimeout(() => setAttempt({ input: attempt.input, tries: attempt.tries + 1 }),
            RETRY_MS[Math.min(attempt.tries, RETRY_MS.length - 1)]);
        }
      } finally {
        if (!controller.signal.aborted && !again) setAttempt(null);
      }
    }, 0);
    return () => {
      clearTimeout(timer);
      clearTimeout(retry);
      controller.abort();
    };
  }, [attempt]);

  useEffect(() => {
    if (!waitUntil) return;
    const timer = setTimeout(() => setWaitUntil(0), Math.max(0, waitUntil - performance.now()));
    return () => clearTimeout(timer);
  }, [waitUntil]);

  return session ? <GuestLive {...session} onLeave={() => {
    saveGrant(null);
    setSession(null);
    setIssue(null);
  }} /> : (
    <GuestEntry
      busy={attempt !== null}
      issue={issue}
      blocked={waitUntil > 0}
      onReset={() => setIssue(null)}
      initialCode={lastInput}
      onJoin={(input) => {
        if (attempt || waitUntil > 0) return;
        setIssue(null);
        setLastInput(input);
        setAttempt({ input, tries: 0 });
      }}
    />
  );
}
