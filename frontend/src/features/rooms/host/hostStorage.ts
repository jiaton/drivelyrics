import { inviteKey, type RoomStatus } from "./hostApi";

type StoredCode = { id: string; version: number; code: string };


export function readCode(userId: number, status: RoomStatus | null) {
  try {
    const raw = localStorage.getItem(inviteKey(userId));
    if (!raw || !status) return null;
    const stored = JSON.parse(raw) as StoredCode;
    return stored.id === status.id && stored.version === status.code_version &&
      /^[23456789ABCDEFGHJKMNPQRSTVWXYZ]{6}$/.test(stored.code) ? stored.code : null;
  } catch {
    return null;
  }
}

export function saveCode(userId: number, room: RoomStatus | null, code?: string) {
  try {
    if (room && code) {
      const stored: StoredCode = { id: room.id, version: room.code_version, code };
      localStorage.setItem(inviteKey(userId), JSON.stringify(stored));
    } else {
      localStorage.removeItem(inviteKey(userId));
    }
  } catch {
    // The open share sheet can still use the in-memory invite.
  }
}
