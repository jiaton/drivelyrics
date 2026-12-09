import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useI18n } from "../../../i18n";
import { navigate } from "../../../lib/nav";
import type { ClientNowPlaying } from "../types";
import {
  approachAction,
  approaching,
  APPROACH_WAIT_MS,
  effectiveKind,
  formatClock,
  formatCountdown,
  islandStatus,
  LIMIT,
  planOf,
  remainingMs,
  SHOW_TIME_AFTER_MS,
  WARN,
  type Dismissal,
  type IslandKind,
  type IslandStatus,
} from "../lib/nextFetch";

const OPEN_MS = 4_000; // how long the pill stays out on its own
const CLOSE_MS = 750; // the collapse (text out, then the shape) — see NowPlayingScreen.css
const TAP_TIMEOUT_MS = 15_000; // "Refreshing…" after a tap gives up waiting for an answer
const NARROW = "(max-width: 600px)"; // phones: the short wording, so the pill fits

type Part = { text: string; cls: "lbl" | "num" | "why"; live?: true };

/**
 * The feed's refresh button, and the pill that grows out of it (owner's picture: the
 * iPhone's Dynamic Island) saying when the next read of the player happens, or why there
 * is none. It opens by itself for a few seconds when the screen opens, after each fetch
 * and after a tap, and for the last 10 s before a planned fetch (not a skip check) until
 * its answer — unless it was just tapped closed for that plan; while a reason holds (paused, a limit, no answer) an amber dot on the
 * button re-opens it. Tapping the button still just refreshes.
 *
 * Car GPU rules (AGENTS.md, lyrics screen): the pill animates transform/opacity only
 * (three layers, NowPlayingScreen.css), and the countdown is written once a second into
 * a text node through a ref — no React state per tick, so neither this component's parent
 * nor LyricsView re-renders for it. Its own state changes only when the message does
 * (the tick opens the pill for an approach with one state change, not one per second).
 */
export function RefreshIsland({ nowPlaying, onRefresh }: { nowPlaying: ClientNowPlaying | null; onRefresh: () => Promise<string | null> }) {
  const { t, lang } = useI18n();
  const s = t.app.island;
  const status: IslandStatus = islandStatus(nowPlaying);

  const [open, setOpen] = useState(false);
  const [closing, setClosing] = useState(false);
  const [updated, setUpdated] = useState(false); // "Updated · next in …" after a fetch
  const [tapped, setTapped] = useState(false); // waiting for the answer to a tap
  const [note, setNote] = useState<string | null>(null); // a refused refresh, briefly
  const [expired, setExpired] = useState(false); // the countdown ran out: fetching now

  const islandRef = useRef<HTMLSpanElement>(null);
  const textRef = useRef<HTMLSpanElement>(null);
  const liveRef = useRef<HTMLSpanElement>(null);
  const closeTimer = useRef<number | undefined>(undefined);
  const statusRef = useRef(status);
  statusRef.current = status;
  const openRef = useRef(false); // `open`, readable from the tick
  const approachRef = useRef(false); // open because a planned fetch is ≤10 s away
  const dismissedRef = useRef<Dismissal | null>(null); // last tap that closed the pill

  const kind: IslandKind = tapped || expired ? "refreshing" : status.kind;

  const collapse = useCallback(() => {
    window.clearTimeout(closeTimer.current);
    openRef.current = false;
    approachRef.current = false;
    setOpen(false);
    setClosing(true);
    closeTimer.current = window.setTimeout(() => {
      setClosing(false);
      setUpdated(false);
      setNote(null);
    }, CLOSE_MS);
  }, []);

  const show = useCallback(
    (holdMs: number | null = OPEN_MS) => {
      window.clearTimeout(closeTimer.current);
      openRef.current = true;
      approachRef.current = false;
      setClosing(false);
      setOpen(true);
      if (holdMs !== null) closeTimer.current = window.setTimeout(collapse, holdMs);
    },
    [collapse],
  );
  useEffect(() => () => window.clearTimeout(closeTimer.current), []);

  const showRef = useRef(show);
  showRef.current = show;
  const collapseRef = useRef(collapse);
  collapseRef.current = collapse;

  const tappedRef = useRef(false);
  const expiredRef = useRef(false);
  const prevKind = useRef<IslandKind | null>(null);
  const prevTrack = useRef<string | null | undefined>(undefined);
  const seenPlan = useRef(false); // the first plan after opening isn't "Updated"

  const measure = () => {
    const island = islandRef.current;
    const text = textRef.current;
    if (island && text) island.style.setProperty("--w", `${Math.ceil(text.scrollWidth) + 42}px`);
  };
  const measureRef = useRef(measure);
  measureRef.current = measure;

  // Each snapshot: open after a fetch (refreshing → planned: the first after opening, a
  // run-out countdown, a tap), on a new track, and when a new reason appears.
  const anchor = nowPlaying?.receivedAtPerf;
  const trackId = nowPlaying?.track_id;
  useEffect(() => {
    if (anchor === undefined) return;
    const was = expiredRef.current ? "refreshing" : prevKind.current;
    const next = statusRef.current.kind;
    const newTrack = prevTrack.current !== undefined && prevTrack.current !== trackId && !!trackId;
    prevTrack.current = trackId;
    expiredRef.current = false;
    setExpired(false);
    prevKind.current = next;
    if (next === "refreshing") return; // a tap shows it; otherwise it lasts a moment
    if (was === null || was === "refreshing" || tappedRef.current || newTrack) {
      const afterTap = tappedRef.current;
      tappedRef.current = false;
      setTapped(false);
      if (next === "none") {
        if (afterTap) collapse();
        return;
      }
      setUpdated(next === "count" && seenPlan.current);
      seenPlan.current = true;
      show();
      return;
    }
    if (next !== was && WARN.has(next)) {
      setUpdated(false);
      show();
      return;
    }
    // The plan moved while the pill was out for its approach: in only if still ≤10 s.
    if (approachRef.current && !approaching(statusRef.current, performance.now())) collapse();
  }, [anchor, trackId, collapse, show]);

  // Once a second: the digits, straight into the DOM. State only when the countdown runs out.
  useEffect(() => {
    const id = window.setInterval(() => {
      const st = statusRef.current;
      const now = performance.now();
      if (!expiredRef.current && st.kind !== "refreshing" && effectiveKind(st, now) === "refreshing") {
        expiredRef.current = true;
        setExpired(true);
      }
      // The last seconds before a planned fetch: one state change to open (or to close).
      const act = approachAction(st, now, { open: openRef.current, approachOpen: approachRef.current, dismissed: dismissedRef.current });
      if (act === "open") {
        const left = remainingMs(st, now) ?? 0;
        showRef.current(left + APPROACH_WAIT_MS); // gives up after waiting as long for the answer
        approachRef.current = true;
        setUpdated(false);
        setNote(null);
      } else if (act === "close") {
        collapseRef.current();
      }
      const left = remainingMs(st, now);
      const live = liveRef.current;
      if (live && left !== null) {
        const text = formatCountdown(left);
        if (live.textContent !== text) {
          const remeasure = live.textContent?.length !== text.length;
          live.textContent = text;
          if (remeasure) measureRef.current();
        }
      }
    }, 1_000);
    return () => window.clearInterval(id);
  }, []);

  const narrow = typeof window !== "undefined" && window.matchMedia?.(NARROW).matches;
  const left = remainingMs(status, performance.now());
  const countdown = left === null ? "" : formatCountdown(left);
  const at = left === null ? "" : formatClock(left, lang);
  const far = left !== null && left > SHOW_TIME_AFTER_MS;

  const parts = ((): Part[] => {
    if (note) return [{ text: note, cls: "why" }];
    switch (kind) {
      case "refreshing":
        return [{ text: s.refreshing, cls: "lbl" }];
      case "count":
        if (narrow) return updated ? [{ text: s.updated, cls: "num" }, { text: "·", cls: "lbl" }, { text: countdown, cls: "num", live: true }] : [{ text: s.nextShort, cls: "lbl" }, { text: countdown, cls: "num", live: true }];
        if (far) return [{ text: updated ? `${s.updated} · ${s.nextAt}` : s.nextAt, cls: "lbl" }, { text: at, cls: "num" }];
        if (updated) return [{ text: s.updated, cls: "num" }, { text: `· ${s.updatedNext}`, cls: "lbl" }, { text: countdown, cls: "num", live: true }];
        return [{ text: s.nextIn, cls: "lbl" }, { text: countdown, cls: "num", live: true }];
      case "retry":
        return narrow ? [{ text: s.retry, cls: "why" }, { text: "·", cls: "lbl" }, { text: countdown, cls: "num", live: true }] : [{ text: s.retry, cls: "why" }, { text: `— ${s.retryIn}`, cls: "lbl" }, { text: countdown, cls: "num", live: true }];
      case "paused":
        return narrow ? [{ text: s.paused, cls: "why" }] : [{ text: s.paused, cls: "why" }, { text: `— ${s.pausedHint}`, cls: "lbl" }];
      case "hourly":
        return narrow ? [{ text: `${s.hourlyShort} ·`, cls: "why" }, { text: at, cls: "num" }] : [{ text: s.hourly, cls: "why" }, { text: `— ${s.hourlyNext}`, cls: "lbl" }, { text: at, cls: "num" }];
      case "monthly":
        return narrow ? [{ text: s.monthlyShort, cls: "why" }] : [{ text: s.monthly, cls: "why" }, { text: `— ${s.monthlyHint}`, cls: "lbl" }];
      case "receiver_hourly":
      case "receiver_monthly":
        return [{ text: narrow ? s.receiverShort : kind === "receiver_hourly" ? s.receiverHourly : s.receiverMonthly, cls: "why" }];
      default:
        return [];
    }
  })();
  const message = parts.map((p) => p.text).join(" ");

  // The pill's width follows the message (not the digits: tabular figures keep it steady).
  useLayoutEffect(measure, [message]);

  const isLimit = !note && LIMIT.has(kind);
  const showDot = !open && !closing && WARN.has(status.kind) && !tapped;

  const dismiss = () => {
    dismissedRef.current = { plan: planOf(statusRef.current), atPerf: performance.now() };
    collapse();
  };

  const tap = () => {
    setNote(null);
    setUpdated(false);
    setTapped(true);
    tappedRef.current = true;
    show(TAP_TIMEOUT_MS);
    onRefresh().then((refused) => {
      if (refused === null) return; // the answer arrives as a snapshot (effect above)
      setTapped(false);
      tappedRef.current = false;
      setNote(refused);
      show();
    });
  };

  return (
    <span className={`refresh-slot${open ? " lit" : ""}${kind === "refreshing" && open ? " spin" : ""}`}>
      <span
        ref={islandRef}
        className={`island${open ? " open" : ""}${closing ? " closing" : ""}`}
        role={open ? "button" : undefined}
        aria-label={open && isLimit ? t.app.island.openFeed : undefined}
        onClick={open ? () => (isLimit ? navigate("/feed") : dismiss()) : undefined}
      >
        <span className="island-cap island-cap-l" />
        <span className="island-mid" />
        <span className="island-cap island-cap-r" />
        <span ref={textRef} className="island-text" aria-live="off">
          {parts.map((p, i) => (
            <span key={i} ref={p.live ? liveRef : undefined} className={`island-${p.cls}`}>
              {p.text}
            </span>
          ))}
          {isLimit ? (
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
              <path d="M9 6l6 6-6 6" />
            </svg>
          ) : null}
        </span>
      </span>
      <button className="refresh-button" onClick={tap} aria-label={t.app.refresh} title={message || t.app.refresh}>
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
          <path d="M20 12a8 8 0 1 1-2.34-5.66" />
          <path d="M20 4v5h-5" />
        </svg>
      </button>
      {showDot ? <button className="refresh-dot" onClick={() => show()} aria-label={s.why} title={message} /> : null}
    </span>
  );
}
