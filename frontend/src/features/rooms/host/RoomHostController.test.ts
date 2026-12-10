import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// A deploy seen from the host's tab: every poll, lease renewal and publish fails for a
// while (connection refused, then 502s from the proxy), then the server is back.
const api = vi.hoisted(() => vi.fn());
vi.mock("../../../lib/api", () => ({
  api,
  ApiError: class ApiError extends Error {
    constructor(readonly status: number) { super(String(status)); }
  },
}));
vi.mock("./hostTab", () => ({ hostTab: async () => "tab-for-tests-0001" }));
vi.mock("./hostStorage", () => ({ readCode: () => "K7M4XZ", saveCode: () => undefined }));
vi.mock("./hostClock", () => ({
  HostClock: class {
    async toWire(value: { mode: string; clock?: { progress_ms: number } }) {
      return "clock" in value ? { mode: value.mode, position: value.clock!.progress_ms } : value;
    }
  },
}));

import { ApiError } from "../../../lib/api";
import { RoomHostController } from "./RoomHostController";
import type { LocalPresentation, RoomStatus } from "./hostApi";

const ROOM: RoomStatus = {
  id: "r1", alias: null, expires_at_ms: 1, viewer_count: 2, mode: "search", epoch: 1, code_version: 1,
  lease: { generation: 1, sequence: 0, expires_at_ms: 1 }, can_resume: false, needs_listen_anchor: false,
};
const search = (progress: number): LocalPresentation => ({
  mode: "search",
  track: { id: "netease:202", title: "Evening Ferry", artist: "Paper Boats", duration_ms: 120_000 },
  lyrics: { source: "netease", song_id: "202" },
  endMs: 120_000,
  clock: {
    is_playing: true, track_id: null, name: null, artist: null, album_art_url: null, duration_ms: null,
    progress_ms: progress, fetched_at: 0, source: "feed", notice: null, next_fetch_in_ms: null,
    next_fetch_reason: null, receivedAtPerf: performance.now(),
  } as LocalPresentation extends { clock: infer C } ? C : never,
});

let down = false;
let lapsed = false; // the lease ran out during the outage; nobody took over
let takenOver = false;
let expiredElsewhere = false; // the other screen's lease ran out too: can_resume
let staleReads = 0; // status reads that still answer from before the takeover
const writes: { method: string; path: string; json?: unknown }[] = [];
function server(path: string, init: { method?: string; json?: unknown } = {}) {
  const method = init.method ?? "GET";
  if (method !== "GET") writes.push({ method, path, json: init.json });
  if (down) return Promise.reject(Math.random() < 0.5 ? new TypeError("Failed to fetch") : new ApiError(502, "proxy"));
  if (takenOver) {
    if (method === "GET" && staleReads > 0) {
      staleReads--;
      return Promise.resolve(ROOM);
    }
    if (method === "POST" && path.endsWith("/lease") && (init.json as { takeover?: boolean }).takeover) {
      takenOver = false;
      return Promise.resolve({ ...ROOM, lease: { generation: 3, sequence: 0, expires_at_ms: 1 } });
    }
    return method === "GET"
      ? Promise.resolve({ ...ROOM, lease: null, can_resume: expiredElsewhere })
      : Promise.reject(new ApiError(409, "conflict"));
  }
  if (lapsed && method === "POST" && path.endsWith("/lease") && (init.json as { generation?: number }).generation === 1) lapsed = false;
  if (lapsed && method === "PATCH") return Promise.reject(new ApiError(409, "conflict"));
  return Promise.resolve(lapsed ? { ...ROOM, lease: null, can_resume: true } : ROOM);
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "performance", "Date"] });
  vi.stubGlobal("window", { addEventListener: vi.fn(), removeEventListener: vi.fn() });
  vi.stubGlobal("document", { addEventListener: vi.fn(), removeEventListener: vi.fn(), visibilityState: "visible" });
  api.mockReset();
  api.mockImplementation(server);
  writes.length = 0;
  down = lapsed = takenOver = expiredElsewhere = false;
  staleReads = 0;
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("host controller through a backend restart", () => {
  it("never publishes waiting or stops sharing, and republishes the newest line once back", async () => {
    const controller = new RoomHostController(1, { desired: search(25_000), enteredHome: false, room: ROOM });
    const disconnect = controller.connect();
    await vi.advanceTimersByTimeAsync(100);
    expect(writes.filter((w) => w.method === "PATCH")).toHaveLength(1);

    down = true;
    controller.setPresentation(search(20_000)); // the host locks another line mid-outage
    await vi.advanceTimersByTimeAsync(60_000); // longer than the 45 s lease: polls and the publish fail
    expect(writes.some((w) => w.method === "PATCH")).toBe(true); // the new line was tried
    expect(writes.some((w) => w.method === "DELETE")).toBe(false);
    expect(writes.every((w) => (w.json as { presentation?: { mode: string } })?.presentation?.mode !== "waiting")).toBe(true);
    expect(controller.snapshot().room?.lease).toBeTruthy();

    down = false;
    lapsed = true;
    writes.length = 0;
    await vi.advanceTimersByTimeAsync(4_000);
    // Back: the lapsed lease is renewed as the same generation, then the newest line goes out.
    expect(writes[0]).toMatchObject({ method: "POST", json: { generation: 1 } });
    const patches = writes.filter((w) => w.method === "PATCH");
    expect(patches.at(-1)?.json).toMatchObject({ presentation: { mode: "search", position: 20_000 } });
    expect(controller.snapshot().room?.lease).toBeTruthy();
    disconnect();
  });

  it("doesn't take the room back from a screen that took over meanwhile", async () => {
    const controller = new RoomHostController(1, { desired: search(25_000), enteredHome: false, room: ROOM });
    const disconnect = controller.connect();
    await vi.advanceTimersByTimeAsync(100);
    down = true;
    await vi.advanceTimersByTimeAsync(60_000);
    down = false;
    takenOver = true;
    writes.length = 0;
    await vi.advanceTimersByTimeAsync(4_000);
    expect(writes).toEqual([]);
    expect(controller.snapshot().room?.lease).toBeNull();
    disconnect();
  });
});

describe("another screen of the owner's takes over", () => {
  const patches = () => writes.filter((w) => w.method === "PATCH");

  it("notices from the status poll within 3 s, stops publishing and never takes it back by itself", async () => {
    const controller = new RoomHostController(1, { desired: search(25_000), enteredHome: false, room: ROOM });
    const disconnect = controller.connect();
    await vi.advanceTimersByTimeAsync(100);
    expect(patches()).toHaveLength(1);

    takenOver = true;
    writes.length = 0;
    const states: (number | null)[] = [];
    controller.subscribe(() => states.push(controller.snapshot().room?.lease?.generation ?? null));
    await vi.advanceTimersByTimeAsync(3_100);
    expect(controller.snapshot().room?.lease).toBeNull();
    expect(controller.snapshot().problem).toBe(false);

    controller.setPresentation(search(30_000)); // this screen moves on: nothing goes out
    {
      await vi.advanceTimersByTimeAsync(60_000);
      expiredElsewhere = true; // even once the other screen's lease ran out
      await vi.advanceTimersByTimeAsync(60_000);
    }
    expect(writes).toEqual([]);
    expect(controller.snapshot().room?.lease).toBeNull();
    expect(controller.snapshot().problem).toBe(false);
    expect(states.filter((value) => value !== null)).toEqual([]); // no flashing back to "in control"

    // A tap takes it back and publishes what this screen shows now.
    controller.setPresentation(search(40_000));
    expect(writes).toEqual([]);
    await controller.takeOver();
    await vi.advanceTimersByTimeAsync(10);
    expect(writes[0]).toMatchObject({ method: "POST", json: { takeover: true } });
    expect(patches()[0]?.json).toMatchObject({ generation: 3, sequence: 1, presentation: { position: 40_000 } });
    disconnect();
  });

  it("a renewal refused with 409 makes it an observer quietly, without retrying", async () => {
    const controller = new RoomHostController(1, { desired: search(25_000), enteredHome: false, room: ROOM });
    const disconnect = controller.connect();
    await vi.advanceTimersByTimeAsync(100);
    await vi.advanceTimersByTimeAsync(14_000);
    takenOver = true;
    staleReads = 1; // the next poll still shows our lease: the 15 s renewal is what finds out
    writes.length = 0;
    await vi.advanceTimersByTimeAsync(4_000);
    expect(writes.filter((w) => w.path.endsWith("/lease"))).toHaveLength(1);
    expect(controller.snapshot().room?.lease).toBeNull();
    expect(controller.snapshot().problem).toBe(false);
    writes.length = 0;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(writes).toEqual([]);
    disconnect();
  });

  it("a publish refused with 409 makes it an observer quietly", async () => {
    const controller = new RoomHostController(1, { desired: search(25_000), enteredHome: false, room: ROOM });
    const disconnect = controller.connect();
    await vi.advanceTimersByTimeAsync(100);
    takenOver = true; // and the screen changes before the next poll
    writes.length = 0;
    controller.setPresentation(search(10_000));
    await vi.advanceTimersByTimeAsync(100);
    expect(patches()).toHaveLength(1);
    expect(controller.snapshot().room?.lease).toBeNull();
    expect(controller.snapshot().problem).toBe(false);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(patches()).toHaveLength(1);
    disconnect();
  });
});
