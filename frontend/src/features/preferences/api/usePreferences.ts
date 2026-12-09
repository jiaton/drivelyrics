import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../../../lib/api";
import { useServerValue } from "../../../lib/useServerValue";
import type { Preferences, PreferencesPatch } from "../types";

const DEFAULTS: Preferences = { show_translation: false, show_album_art: true, keep_screen_awake: true, lyrics_source: "auto", show_jyutping: false, sync_offset_ms: 0 };

/**
 * `preferences` is optimistic (the modal should feel instant); `saved` is the server's
 * row as last confirmed. Anything the *server* reads preferences for — which lyrics
 * source to try first — must key off `saved`, or a request can race ahead of the PUT
 * and come back computed from the old value.
 */
export function usePreferences() {
  // The server's row, retried while the network comes up and drawn from this device's
  // last answer meanwhile (lib/useServerValue) — a copy, not a second store.
  const { value, setValue, error } = useServerValue<Preferences>("/api/preferences", "preferences");
  const [preferences, setPreferences] = useState<Preferences>(() => value ?? DEFAULTS);
  // Not yet sent (a debounced change, e.g. the lyrics screen's timing taps): kept on top of
  // whatever the server answers meanwhile, so an older answer can't undo a newer tap.
  const pending = useRef<PreferencesPatch | null>(null);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => {
    if (value) setPreferences(pending.current ? { ...value, ...pending.current } : value);
  }, [value]);
  // Unreachable for a while with nothing cached: the server falls back to the same
  // defaults, so lyrics can be asked for meanwhile; the real row replaces them on arrival.
  const saved = value ?? (error ? DEFAULTS : null);
  const [saveError, setSaveError] = useState<string | null>(null);

  const flush = useCallback(() => {
    window.clearTimeout(timer.current);
    const patch = pending.current;
    pending.current = null;
    if (!patch) return;
    api<Preferences>("/api/preferences", { method: "PUT", json: patch })
      .then((body) => {
        setValue(body); // reconcile with the server's authoritative row
        setPreferences(pending.current ? { ...body, ...pending.current } : body);
      })
      .catch((err: Error) => setSaveError(err.message));
  }, [setValue]);
  useEffect(() => flush, [flush]); // leaving the screen still saves the last tap

  /** Applies at once; `debounceMs` holds the PUT until that long after the last change. */
  const updatePreferences = useCallback(
    (patch: PreferencesPatch, { debounceMs = 0 }: { debounceMs?: number } = {}) => {
      setPreferences((prev) => ({ ...prev, ...patch }));
      pending.current = { ...pending.current, ...patch };
      window.clearTimeout(timer.current);
      if (debounceMs > 0) timer.current = window.setTimeout(flush, debounceMs);
      else flush();
    },
    [flush],
  );

  return { preferences, saved, loading: saved === null, error: saveError ?? error, updatePreferences };
}
