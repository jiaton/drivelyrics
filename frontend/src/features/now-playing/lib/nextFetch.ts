import type { ClientNowPlaying } from "../types";

/**
 * What the feed's refresh pill says, from a snapshot's next_fetch_in_ms / _reason and
 * notice. Pure. Times are on this device's clock only: `in_ms` was measured by the
 * server when it made the snapshot, and is counted down from `receivedAtPerf`
 * (performance.now() at receipt) — server and device wall clocks are never compared.
 */
export type IslandKind =
  | "none" // nothing planned, nothing wrong: no pill
  | "refreshing" // a fetch is due now / asked for
  | "count" // next automatic fetch in …
  | "retry" // the last fetch went unanswered; trying again in …
  | "paused" // nothing planned while paused (no paused check)
  | "hourly" // this app's hourly limit, until …
  | "monthly" // this app's monthly budget
  | "receiver_hourly" // the user's side reports its own limit
  | "receiver_monthly";

type Reason = ClientNowPlaying["next_fetch_reason"];

export interface IslandStatus {
  kind: IslandKind;
  /** the plan's reason as the server sent it (null without a plan or for Spotify) */
  reason: Reason;
  /** ms until the next fetch, as of `anchorPerf`; null when there is no time */
  inMs: number | null;
  anchorPerf: number;
}

/** Statuses that keep the amber dot on the collapsed button. */
export const WARN: ReadonlySet<IslandKind> = new Set(["retry", "paused", "hourly", "monthly", "receiver_hourly", "receiver_monthly"]);
/** Statuses whose open pill leads to the feed settings. */
export const LIMIT: ReadonlySet<IslandKind> = new Set(["hourly", "monthly", "receiver_hourly", "receiver_monthly"]);

export function islandStatus(np: ClientNowPlaying | null): IslandStatus {
  const anchorPerf = np?.receivedAtPerf ?? 0;
  const inMs = np?.next_fetch_in_ms ?? null;
  const kind = ((): IslandKind => {
    if (!np || np.source !== "feed") return "none";
    switch (np.next_fetch_reason) {
      case "hourly":
      case "monthly":
        return np.next_fetch_reason;
    }
    // The user's side limits itself: fetches go out, but it won't read the player.
    if (np.notice === "receiver_hourly" || np.notice === "receiver_monthly") return np.notice;
    switch (np.next_fetch_reason) {
      case "opened":
      case "refresh":
        return "refreshing";
      case "retry":
        return "retry";
      case "paused":
        return "paused";
      case "track_ending":
      case "skip_check":
      case "paused_check":
        return "count";
      default:
        return "none";
    }
  })();
  const reason = np?.source === "feed" ? np.next_fetch_reason : null;
  return { kind, reason, inMs, anchorPerf };
}

export function remainingMs(status: IslandStatus, nowPerf: number): number | null {
  return status.inMs === null ? null : status.inMs - (nowPerf - status.anchorPerf);
}

/** A countdown that has run out means the fetch is happening. */
export function effectiveKind(status: IslandStatus, nowPerf: number): IslandKind {
  const left = remainingMs(status, nowPerf);
  if ((status.kind === "count" || status.kind === "retry") && left !== null && left <= 0) return "refreshing";
  return status.kind;
}

/** m:ss, rounded up so it never shows 0:00 while still waiting. */
export function formatCountdown(ms: number): string {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/** Further away than this, the pill names a time of day instead of counting down. */
export const SHOW_TIME_AFTER_MS = 10 * 60_000;

/** The time of day `ms` from now, on this device's clock and in its locale. */
export function formatClock(ms: number, lang: "en" | "zh"): string {
  return new Intl.DateTimeFormat(lang === "zh" ? "zh-CN" : undefined, { hour: "numeric", minute: "2-digit" }).format(Date.now() + ms);
}

/** The pill opens by itself this long before a planned fetch ("Next refresh in 0:09"). */
export const APPROACH_MS = 10_000;
/** After the countdown ran out it says "Refreshing…" at most this long, waiting for the answer. */
export const APPROACH_WAIT_MS = 15_000;
/** A pill tapped closed this long before an approach began keeps it from popping for that plan. */
export const DISMISS_MEMORY_MS = 10_000;
/** Plans whose approach opens the pill. Not skip_check: every 30–60 s it would be chatty. */
const APPROACH_REASONS: ReadonlySet<Reason> = new Set<Reason>(["track_ending", "refresh", "retry", "paused_check"]);
/** Kinds those plans map to when nothing (a limit, the receiver's own limit) overrides them. */
const APPROACH_KINDS: ReadonlySet<IslandKind> = new Set<IslandKind>(["count", "retry", "refreshing"]);

/** A plan as this device sees it: why, and when (performance.now() clock). */
export interface Plan {
  reason: Reason;
  duePerf: number;
}

export function planOf(status: IslandStatus): Plan | null {
  if (status.inMs === null || status.reason === null) return null;
  return { reason: status.reason, duePerf: status.anchorPerf + status.inMs };
}

/** Snapshots repeat a plan with a freshly measured in_ms: allow for transit jitter. */
export function samePlan(a: Plan | null, b: Plan | null): boolean {
  return !!a && !!b && a.reason === b.reason && Math.abs(a.duePerf - b.duePerf) <= 2_000;
}

/** Whether `status` is in its approach window: a planned fetch ≤ APPROACH_MS away, or just due. */
export function approaching(status: IslandStatus, nowPerf: number): boolean {
  if (!APPROACH_REASONS.has(status.reason) || !APPROACH_KINDS.has(status.kind)) return false;
  const left = remainingMs(status, nowPerf);
  return left !== null && left <= APPROACH_MS && left > -APPROACH_WAIT_MS;
}

export interface Dismissal {
  plan: Plan | null;
  atPerf: number;
}

/**
 * What the once-a-second tick does about the approach: open the pill, collapse an
 * approach pill whose plan moved away (or turned into a limit), or nothing.
 * `approachOpen` = the pill is open because of an approach (not after a fetch or a tap).
 */
export function approachAction(
  status: IslandStatus,
  nowPerf: number,
  ui: { open: boolean; approachOpen: boolean; dismissed: Dismissal | null },
): "open" | "close" | null {
  if (!approaching(status, nowPerf)) return ui.approachOpen ? "close" : null;
  if (ui.open) return null;
  const plan = planOf(status);
  const d = ui.dismissed;
  if (d && plan && samePlan(d.plan, plan) && d.atPerf >= plan.duePerf - APPROACH_MS - DISMISS_MEMORY_MS) return null;
  return "open";
}
