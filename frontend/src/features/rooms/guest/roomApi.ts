import { TIMEOUT_MS } from "../../../lib/retry";
import type { Schema } from "../../../lib/schema";
import type { LyricsPayload } from "../../now-playing/types";

export type Snapshot = Schema<"RoomSnapshot">;
export type Grant = { token: string };

const prefix = "/api/rooms";
const storageKey = "roomGuest.grant";

export function normalizeCode(input: string): string | null {
  const code = input.replace(/[\s-]/g, "");
  return /^[23456789ABCDEFGHJKMNPQRSTVWXYZ]{6}$/i.test(code) ? code.toUpperCase() : null;
}

export function readGrant(): Grant | null {
  try {
    const token = sessionStorage.getItem(storageKey);
    return token ? { token } : null;
  } catch {
    return null;
  }
}

export function saveGrant(grant: Grant | null) {
  try {
    if (grant) sessionStorage.setItem(storageKey, grant.token);
    else sessionStorage.removeItem(storageKey);
  } catch {
    // The current admission still works in memory if storage is unavailable.
  }
}

export class RoomError extends Error {
  constructor(readonly status: number, readonly retryMs = 0) {
    super(`Room request failed (${status})`);
  }
}

/** What a failed join means for the entry screen. No answer, or a server error (a
 *  deploy, a proxy before a starting backend), is retried; a 4xx is an answer. */
export function joinIssue(error: unknown): "throttled" | "invalid" | "unreachable" | "retrying" {
  if (!(error instanceof RoomError) || error.status >= 500) return "retrying";
  if (error.status === 429) return "throttled";
  if (error.status === 404) return "invalid";
  return "unreachable";
}

async function request(path: string, signal: AbortSignal, grant?: Grant, body?: object) {
  const headers = new Headers();
  if (grant) headers.set("Authorization", `Bearer ${grant.token}`);
  if (body) headers.set("Content-Type", "application/json");
  const response = await fetch(prefix + path, {
    method: body ? "POST" : "GET",
    body: body ? JSON.stringify(body) : undefined,
    headers,
    signal,
    credentials: "omit",
    cache: "no-store",
    redirect: "error",
    referrerPolicy: "no-referrer",
  });
  if (!response.ok) {
    // Room endpoints use Retry-After delta seconds.
    const seconds = Number(response.headers.get("Retry-After"));
    throw new RoomError(response.status, Number.isFinite(seconds) ? Math.max(0, seconds * 1000) : 0);
  }
  return response;
}

async function json<T>(path: string, signal: AbortSignal, grant?: Grant, body?: object): Promise<T> {
  const timeout = new AbortController();
  const abort = () => timeout.abort();
  if (signal.aborted) abort();
  else signal.addEventListener("abort", abort, { once: true });
  const timer = setTimeout(abort, TIMEOUT_MS);
  try {
    const response = await request(path, timeout.signal, grant, body);
    return await response.json() as T;
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", abort);
  }
}

export async function exchange(invite: string | Grant, signal: AbortSignal): Promise<Grant | null> {
  const result = typeof invite === "string"
    ? await json<Schema<"RoomJoin">>("/join", signal, undefined, { code: invite })
    : await json<Schema<"RoomJoin">>("/join", signal, invite, {});
  return result.state === "active" && result.grant ? { token: result.grant } : null;
}

export const readTime = (grant: Grant, signal: AbortSignal) => json<Schema<"RoomTime">>("/time", signal, grant);
export const readLyrics = (revision: number, grant: Grant, signal: AbortSignal) =>
  json<LyricsPayload>(`/lyrics?revision=${revision}`, signal, grant);

export async function streamRoom(grant: Grant, signal: AbortSignal, onActivity: () => void, onSnapshot: (snapshot: Snapshot) => void) {
  const response = await request("/stream", signal, grant);
  if (!response.body || !response.headers.get("Content-Type")?.startsWith("text/event-stream")) throw new Error("Expected room stream");
  const reader = response.body.getReader();
  const decode = new TextDecoder();
  const parser = snapshotParser(onSnapshot);
  try {
    while (!signal.aborted) {
      const chunk = await reader.read();
      if (chunk.done || signal.aborted) return;
      onActivity();
      parser(decode.decode(chunk.value, { stream: true }));
    }
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

/** Fetch SSE carries the scoped grant in a header. Frames can split anywhere in a network chunk. */
export function snapshotParser(onSnapshot: (snapshot: Snapshot) => void) {
  let partial = "";
  let event = "";
  let data = "";
  return (chunk: string) => {
    const lines = (partial + chunk).split("\n");
    partial = lines.pop() ?? "";
    for (const raw of lines) {
      const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
      if (!line) {
        if (event === "snapshot" && data) onSnapshot(JSON.parse(data) as Snapshot);
        event = data = "";
      } else if (line.startsWith("event:")) {
        event = line.slice(6).trim();
      } else if (line.startsWith("data:")) {
        data += line.slice(5).replace(/^ /, "") + "\n";
      }
    }
    if (partial.length + data.length > 256_000) throw new Error("Oversized room stream frame");
  };
}
