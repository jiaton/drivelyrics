import { useEffect, useState } from "react";
import { RETRY_MS, TIMEOUT_MS } from "../../../lib/retry";
import { exchange, RoomError, saveGrant, streamRoom, type Grant, type Snapshot } from "./roomApi";

const HEARTBEAT_TIMEOUT_MS = 25_000; // backend sends a comment every 10 s
const RENEW_MS = 25 * 60_000; // refresh ahead of the 30-minute grant deadline

type Status = "connecting" | "live" | "reconnecting" | "full" | "throttled" | "ended" | "invalid";
type Connection = {
  status: Status;
  snapshot: Snapshot | null;
  grant: Grant;
  generation: number;
};

export function useRoomStream(initialGrant: Grant, resumed: boolean, ended: boolean): Connection {
  const [connection, setConnection] = useState<Connection>({
    status: "connecting", snapshot: null, grant: initialGrant, generation: 0,
  });
  useEffect(() => {
    if (ended) {
      saveGrant(null);
      return;
    }
    const lifetime = new AbortController();
    let socket: AbortController | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let grant = initialGrant;
    let renewAt = resumed ? 0 : performance.now() + RENEW_MS;
    let retryAfter = 0;
    let attempt = 0;
    let lastActivity = 0;

    const finish = (status: "ended" | "invalid") => {
      saveGrant(null);
      setConnection((state) => ({ ...state, status, snapshot: null }));
      lifetime.abort();
      socket?.abort();
    };

    async function connect() {
      if (lifetime.signal.aborted || socket) return;
      socket = new AbortController();
      let watchdog: ReturnType<typeof setTimeout> | undefined;
      const armWatchdog = (ms: number) => {
        clearTimeout(watchdog);
        watchdog = setTimeout(() => socket?.abort(), ms);
      };
      try {
        if (performance.now() >= renewAt) {
          const fresh = await exchange(grant, lifetime.signal);
          if (lifetime.signal.aborted) return;
          if (!fresh) return finish("ended");
          grant = fresh;
          saveGrant(grant);
          renewAt = performance.now() + RENEW_MS;
        }
        const signal = socket.signal;
        let first = true;
        lastActivity = performance.now();
        armWatchdog(TIMEOUT_MS);
        await streamRoom(grant, signal, () => {
          lastActivity = performance.now();
          armWatchdog(Math.min(HEARTBEAT_TIMEOUT_MS, Math.max(0, renewAt - performance.now())));
        }, (snapshot) => {
          if (snapshot.availability === "ended") return finish("ended");
          const newConnection = first;
          first = false;
          attempt = 0;
          setConnection((state) => ({
            grant, status: "live", snapshot, generation: state.generation + Number(newConnection),
          }));
        });
        schedule("reconnecting");
      } catch (error) {
        if (lifetime.signal.aborted) return;
        if (error instanceof RoomError) {
          if (error.status === 410) return finish("ended");
          if (error.status === 401 && performance.now() >= renewAt) return finish("invalid");
          if (error.status === 401) {
            renewAt = 0;
            return schedule("reconnecting", 0, true);
          }
          if (error.status === 409) return schedule("full", error.retryMs);
          if (error.status === 429) return schedule("throttled", error.retryMs);
          if (error.status === 403 || error.status === 404) return finish("invalid");
        }
        schedule("reconnecting");
      } finally {
        clearTimeout(watchdog);
        socket = undefined;
      }
    }

    function schedule(status: Status, serverWait = 0, immediate = false) {
      if (lifetime.signal.aborted) return;
      setConnection((state) => ({ ...state, status }));
      const delay = immediate ? 0 : RETRY_MS[Math.min(attempt++, RETRY_MS.length - 1)] * (0.8 + Math.random() * 0.4);
      retryAfter = performance.now() + serverWait;
      timer = setTimeout(() => void connect(), Math.max(delay, serverWait));
    }

    function wake() {
      if (lifetime.signal.aborted) return;
      if (socket) {
        const now = performance.now();
        if (lastActivity && (now - lastActivity >= HEARTBEAT_TIMEOUT_MS || now >= renewAt)) socket.abort();
        return;
      }
      clearTimeout(timer);
      timer = setTimeout(() => void connect(), Math.max(0, retryAfter - performance.now()));
    }
    function onVisible() {
      if (document.visibilityState === "visible") wake();
    }

    window.addEventListener("online", wake);
    window.addEventListener("pageshow", wake);
    document.addEventListener("visibilitychange", onVisible);
    timer = setTimeout(() => void connect(), 0); // Strict Mode can dispose before the first admission
    return () => {
      lifetime.abort();
      socket?.abort();
      clearTimeout(timer);
      window.removeEventListener("online", wake);
      window.removeEventListener("pageshow", wake);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [initialGrant, resumed, ended]);
  return connection;
}
