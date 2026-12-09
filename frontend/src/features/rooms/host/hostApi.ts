// Shared by the first-load room probe and the lazy host controller: keep it small.
import type { Schema } from "../../../lib/schema";
import type { ClientNowPlaying } from "../../now-playing/types";

export type RoomStatus = Schema<"RoomHostStatus">;
export type Presentation = Schema<"RoomStart">["presentation"];
export type Identity = Schema<"RoomLyricsIdentity">;
type Track = Schema<"RoomTrack">;
export type LocalPresentation = Extract<Presentation, { mode: "live" | "waiting" }> | {
  mode: "search" | "listen";
  track: Track;
  clock: ClientNowPlaying;
  endMs: number;
  lyrics: Identity | null;
};

export const CURRENT = "/api/rooms/current";
export const WAITING = { mode: "waiting" } as const;

export function lyricsIdentity(source: string, songId: string): Identity | null {
  return (source === "netease" || source === "lrclib") && songId ? { source, song_id: songId } : null;
}

export function isPlayable(presentation: LocalPresentation) {
  return !("clock" in presentation) || performance.now() < endAt(presentation);
}

export function endAt(presentation: Extract<LocalPresentation, { clock: ClientNowPlaying }>) {
  return presentation.clock.receivedAtPerf + presentation.endMs - (presentation.clock.progress_ms ?? 0);
}

/** Where the host device keeps its room's invite code (hostStorage); other tabs watch it. */
export function inviteKey(userId: number) {
  return `room-host-invite:${userId}`;
}
