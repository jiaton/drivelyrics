import { useCallback } from "react";
import { api } from "../../../lib/api";
import { useServerValue } from "../../../lib/useServerValue";
import type { SpotifyStatus } from "../types";

export function useSpotifyStatus() {
  const { value: status, setValue: setStatus, error, refresh } = useServerValue<SpotifyStatus>("/api/spotify/status");

  const saveApp = useCallback(async (clientId: string, clientSecret: string) => {
    setStatus(await api<SpotifyStatus>("/api/spotify/app", { method: "PUT", json: { client_id: clientId, client_secret: clientSecret } }));
  }, [setStatus]);

  const removeApp = useCallback(async () => {
    setStatus(await api<SpotifyStatus>("/api/spotify/app", { method: "DELETE" }));
  }, [setStatus]);

  return { status, error, refresh, saveApp, removeApp };
}
