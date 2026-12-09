/**
 * Mouse wheel / trackpad scrolling for the lyrics, without a per-frame loop: each wheel
 * event moves the track by its deltaY at once (transition off), through the same
 * rubber-band as a drag. Trackpads send their own inertial tail as more wheel events,
 * so there is no fling on top. "Rest" is WHEEL_REST_MS without a wheel event; the
 * component then springs back from past the ends and, while following, starts the same
 * 5 s snap-back as a released drag. Like a drag, it only browses: it never anchors
 * play-along (owner, 2026-12-09 — only a tap on a line does).
 */
import { rubberBand } from "./fling";

/** No wheel event for this long = the scroll has come to rest. */
export const WHEEL_REST_MS = 150;
/** DOM_DELTA_LINE: a 3-line notch (Firefox) ≈ 100 px, a pixel-mode notch in Chrome. */
export const WHEEL_LINE_PX = 100 / 3;

const DOM_DELTA_LINE = 1;
const DOM_DELTA_PAGE = 2;

type WheelLike = Pick<WheelEvent, "deltaX" | "deltaY" | "deltaMode" | "ctrlKey">;

/** Ours to handle? Not ctrl+wheel (pinch-zoom / browser zoom), not a sideways-only scroll. */
export function handlesWheel(e: WheelLike): boolean {
  if (e.ctrlKey) return false;
  if (e.deltaY === 0) return false;
  return Math.abs(e.deltaY) >= Math.abs(e.deltaX);
}

/** deltaY in pixels, whatever the event's deltaMode. */
export function wheelDeltaPx(e: Pick<WheelEvent, "deltaY" | "deltaMode">, pageHeightPx: number): number {
  if (e.deltaMode === DOM_DELTA_LINE) return e.deltaY * WHEEL_LINE_PX;
  if (e.deltaMode === DOM_DELTA_PAGE) return e.deltaY * pageHeightPx;
  return e.deltaY;
}

/** The inverse of `rubberBand`: the unresisted offset that shows at `shown`. Lets a
 *  wheel gesture that starts mid-spring-back carry on without a jump. */
export function unRubberBand(shown: number, min: number, max: number, dimension: number): number {
  const unresist = (y: number) => {
    const capped = Math.min(y, dimension * 0.999);
    return (capped * dimension) / (0.55 * (dimension - capped));
  };
  if (shown > max) return max + unresist(shown - max);
  if (shown < min) return min - unresist(min - shown);
  return shown;
}

/** One wheel event: the new unresisted offset and what to show. Scrolling down
 *  (deltaY > 0) moves the lyrics up. */
export function wheelStep(raw: number, deltaPx: number, min: number, max: number, dimension: number): { raw: number; shown: number } {
  const next = raw - deltaPx;
  return { raw: next, shown: rubberBand(next, min, max, dimension) };
}

/** Calls `onRest` once, WHEEL_REST_MS after the last `push()`. */
export class WheelRest {
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly onRest: () => void, private readonly restMs = WHEEL_REST_MS) {}

  get active(): boolean {
    return this.timer !== null;
  }

  push(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      this.onRest();
    }, this.restMs);
  }

  /** Drop a pending rest without calling it (a drag took over, or unmount). */
  cancel(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
  }
}
