import { useCallback, useEffect, useRef, useState } from "react";
import { useI18n } from "../../../i18n";
import { formatOffset, stepOffset, SYNC_LIMIT_MS } from "../lib/syncOffset";

const HIDE_MS = 4_000; // after the last tap

/**
 * Lyrics timing on the lyrics screen itself (owner 2026-11-27; until then only in the
 * settings dialog): a stopwatch in the header opens a capsule under it — −, the offset,
 * +, Reset — that hides 4 s after the last tap. "+" = lines change earlier, the
 * preference's own sign. Each tap goes through `onChange` at once (the lyrics move on
 * LyricsView's next tick); the parent saves it debounced.
 *
 * The open state and the hide timer live here, so opening, closing and hiding re-render
 * this component only — not NowPlayingScreen, not LyricsView. Shown/hidden by a class:
 * opacity + transform (NowPlayingScreen.css).
 */
export function SyncOffsetControl({ value, onChange }: { value: number; onChange: (ms: number) => void }) {
  const { t } = useI18n();
  const s = t.app.timing;
  const [open, setOpen] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  const rootRef = useRef<HTMLSpanElement>(null);

  const holdOpen = useCallback(() => {
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setOpen(false), HIDE_MS);
  }, []);
  useEffect(() => () => window.clearTimeout(timer.current), []);

  // A tap anywhere else closes it (the lyrics' own tap still does what it does).
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) {
        window.clearTimeout(timer.current);
        setOpen(false);
      }
    };
    document.addEventListener("pointerdown", away, true);
    return () => document.removeEventListener("pointerdown", away, true);
  }, [open]);

  const toggle = () => {
    if (open) {
      window.clearTimeout(timer.current);
      setOpen(false);
    } else {
      setOpen(true);
      holdOpen();
    }
  };
  const set = (next: number) => {
    holdOpen(); // every tap restarts the 4 s
    if (next !== value) onChange(next);
  };

  const text = formatOffset(value);
  const caption = value === 0 ? s.onTime : value > 0 ? s.earlier : s.later;
  return (
    <span ref={rootRef} className="timing">
      <button
        className={`timing-button${value !== 0 ? " set" : ""}${open ? " open" : ""}`}
        onClick={toggle}
        aria-label={s.label}
        aria-expanded={open}
        title={value === 0 ? s.label : `${s.label}: ${text}`}
      >
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
          <circle cx="12" cy="13.5" r="7.5" />
          <path d="M10 2.5h4M12 2.5V6M12 13.5l3-3M19 6.5l1.5-1.5" />
        </svg>
        {value !== 0 ? <span className="timing-value">{text}</span> : null}
      </button>
      <span className={`timing-capsule${open ? " show" : ""}`} role="group" aria-label={s.label} aria-hidden={!open}>
        <button className="timing-step" onClick={() => set(stepOffset(value, -1))} aria-label={s.stepLater} disabled={!open || value <= -SYNC_LIMIT_MS}>
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden>
            <path d="M5 12h14" />
          </svg>
        </button>
        <span className="timing-readout" aria-live="polite">
          <span className="timing-num">{text}</span>
          <span className="timing-cap">{caption}</span>
        </span>
        <button className="timing-step" onClick={() => set(stepOffset(value, 1))} aria-label={s.stepEarlier} disabled={!open || value >= SYNC_LIMIT_MS}>
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden>
            <path d="M5 12h14M12 5v14" />
          </svg>
        </button>
        <span className="timing-sep" aria-hidden />
        <button className="timing-reset" onClick={() => set(0)} disabled={!open || value === 0}>
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
            <path d="M4 12a8 8 0 1 0 2.34-5.66" />
            <path d="M4 4v5h5" />
          </svg>
          <span>{s.reset}</span>
        </button>
      </span>
    </span>
  );
}
