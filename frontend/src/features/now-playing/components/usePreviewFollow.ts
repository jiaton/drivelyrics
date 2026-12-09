import { useCallback, useEffect, useRef, useState } from "react";
import { lineAt, playbackPosition, type PlaybackClock } from "../lib/playbackPosition";
import type { LyricLine } from "../types";

/** How often the preview re-reads the clock: a line lasts seconds, so a few times a second is plenty. */
const TICK_MS = 250;
/** Lines of context kept above the current one — fewer when they'd take much of the view. */
const CONTEXT_LINES = 2;
const CONTEXT_MAX_SHARE = 0.4;
const SCROLL_KEYS = new Set(["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " "]);

export interface PreviewClock {
  nowPlayingRef: React.RefObject<PlaybackClock | null>;
  syncOffsetMs: number;
}

/**
 * Keeps the picker's preview on the line being sung now: re-reads the clock every
 * TICK_MS, marks that line (`data-current`, straight on the element) and scrolls it
 * into view with a line or two above it. React state changes only when what's shown
 * around the lines changes (paused or not, following or not), never per tick.
 *
 * The reader takes over by scrolling — wheel, touch, keys, the scrollbar; the scroll
 * event itself is not used, so the preview's own scrolling never counts — and `resume`
 * ("Now") gives it back.
 */
export function usePreviewFollow({ lines, synced, trackId, clock }: { lines: LyricLine[] | null; synced: boolean; trackId: string; clock?: PreviewClock }) {
  const areaRef = useRef<HTMLDivElement>(null); // the ScrollArea's root: holds the scrollbars too
  const viewportRef = useRef<HTMLDivElement>(null);
  const [following, setFollowing] = useState(true);
  const [status, setStatus] = useState<{ positioned: boolean; pausedAtMs: number | null }>({ positioned: false, pausedAtMs: null });
  const syncOffsetRef = useRef(clock?.syncOffsetMs ?? 0);
  syncOffsetRef.current = clock?.syncOffsetMs ?? 0;
  const nowPlayingRef = clock?.nowPlayingRef;

  // The reader scrolling by hand stops following.
  useEffect(() => {
    const area = areaRef.current;
    if (!area) return;
    const stop = () => setFollowing(false);
    const onKey = (e: KeyboardEvent) => SCROLL_KEYS.has(e.key) && stop();
    // On the scrollbar (outside the viewport): a drag of the thumb or a click on the track.
    const onPointer = (e: PointerEvent) => !viewportRef.current?.contains(e.target as Node) && stop();
    area.addEventListener("wheel", stop, { passive: true });
    area.addEventListener("touchmove", stop, { passive: true });
    area.addEventListener("keydown", onKey);
    area.addEventListener("pointerdown", onPointer);
    return () => {
      area.removeEventListener("wheel", stop);
      area.removeEventListener("touchmove", stop);
      area.removeEventListener("keydown", onKey);
      area.removeEventListener("pointerdown", onPointer);
    };
  }, []);

  const everPlacedRef = useRef(false); // the first placement jumps; later ones (a new line, "Now") glide
  useEffect(() => {
    const viewport = viewportRef.current;
    if (!lines || !viewport) return;
    let shown: number | null = null; // the marked line's index
    let last = { positioned: false, pausedAtMs: null as number | null };

    const tick = () => {
      const position = playbackPosition(nowPlayingRef?.current, trackId, performance.now(), syncOffsetRef.current);
      const index = lineAt(lines, synced, position);
      const els = viewport.querySelectorAll<HTMLElement>("[data-line]");

      if (index !== shown) {
        if (shown !== null) els[shown]?.removeAttribute("data-current");
        if (index !== null && index >= 0) els[index]?.setAttribute("data-current", "");
        if (following && index !== null) {
          scrollToLine(viewport, els, index, everPlacedRef.current);
          everPlacedRef.current = true;
        }
        shown = index;
      }

      const next = {
        positioned: index !== null,
        pausedAtMs: index !== null && position && !position.playing ? Math.floor(position.progressMs / 1000) * 1000 : null,
      };
      if (next.positioned !== last.positioned || next.pausedAtMs !== last.pausedAtMs) {
        last = next;
        setStatus(next);
      }
    };

    tick();
    const id = setInterval(tick, TICK_MS);
    return () => {
      clearInterval(id);
      if (shown !== null && shown >= 0) viewport.querySelectorAll("[data-line]")[shown]?.removeAttribute("data-current");
    };
  }, [lines, synced, trackId, nowPlayingRef, following]);

  const resume = useCallback(() => setFollowing(true), []);

  return { areaRef, viewportRef, following, positioned: status.positioned, pausedAtMs: status.pausedAtMs, resume };
}

function scrollToLine(viewport: HTMLElement, els: NodeListOf<HTMLElement>, index: number, smooth: boolean) {
  const view = viewport.getBoundingClientRect();
  let top = 0;
  const line = els[index];
  if (index >= 0 && line) {
    let anchor = line;
    for (let k = 1; k <= CONTEXT_LINES && els[index - k]; k++) {
      const above = els[index - k];
      if (line.getBoundingClientRect().top - above.getBoundingClientRect().top > view.height * CONTEXT_MAX_SHARE) break;
      anchor = above;
    }
    top = viewport.scrollTop + anchor.getBoundingClientRect().top - view.top;
  }
  viewport.scrollTo({ top, behavior: smooth ? "smooth" : "auto" });
}
