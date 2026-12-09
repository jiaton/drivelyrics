export const SYNC_STEP_MS = 250; // = the settings slider's step
export const SYNC_LIMIT_MS = 3_000; // = the server's range (PreferencesUpdate.sync_offset_ms)

/** The offset after one more step (±1), kept in the server's range. */
export function stepOffset(ms: number, direction: 1 | -1): number {
  return Math.max(-SYNC_LIMIT_MS, Math.min(SYNC_LIMIT_MS, ms + direction * SYNC_STEP_MS));
}

/** "+0.5 s", "−0.25 s", "0 s" (a real minus sign; one decimal unless quarters need two). */
export function formatOffset(ms: number): string {
  if (ms === 0) return "0 s";
  const s = Math.abs(ms) / 1000;
  return `${ms > 0 ? "+" : "−"}${s % 0.5 ? s.toFixed(2) : s.toFixed(1)} s`;
}
