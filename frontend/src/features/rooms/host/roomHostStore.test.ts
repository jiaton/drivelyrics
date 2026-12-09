import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => vi.fn());
const made = vi.hoisted(() => [] as { seed: unknown; connected: boolean; presented: unknown[] }[]);
vi.mock("../../../lib/api", () => ({ api }));
vi.mock("./hostTab", () => ({ hostTab: async () => "tab-for-tests-0001" }));
vi.mock("./RoomHostController", () => ({
  RoomHostController: class {
    record: { seed: unknown; connected: boolean; presented: unknown[] };
    constructor(_userId: number, seed: unknown) {
      this.record = { seed, connected: false, presented: [] };
      made.push(this.record);
    }
    subscribe() { return () => undefined; }
    snapshot() { return { room: null, code: null, opened: true, busy: false, problem: false }; }
    connect() { this.record.connected = true; return () => undefined; }
    setPresentation(value: unknown) { this.record.presented.push(value); }
    open() {}
  },
}));

import { RoomHostStore } from "./roomHostStore";

const ROOM = { id: "r1", alias: null, expires_at_ms: 1, viewer_count: 2, mode: "search", epoch: 1, code_version: 1, lease: null, can_resume: false, needs_listen_anchor: false };
const LIVE = { mode: "live", source: "feed" } as const;
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
  made.length = 0;
  api.mockReset();
  vi.stubGlobal("window", { addEventListener: vi.fn(), removeEventListener: vi.fn() });
  vi.stubGlobal("document", { addEventListener: vi.fn(), removeEventListener: vi.fn(), visibilityState: "visible" });
});
afterEach(() => vi.unstubAllGlobals());

describe("room host store (first load)", () => {
  it("asks once and loads no controller when there is no room", async () => {
    api.mockResolvedValue(null);
    const store = new RoomHostStore(1);
    store.connect();
    store.setPresentation(LIVE);
    await settle();
    expect(api).toHaveBeenCalledTimes(1);
    expect(made).toEqual([]);
    expect(store.snapshot().room).toBeNull();
  });

  it("loads the controller when a room exists and hands over what the screen shows", async () => {
    api.mockResolvedValue(ROOM);
    const store = new RoomHostStore(1);
    store.setPresentation(LIVE);
    store.connect();
    await vi.waitFor(() => expect(made).toHaveLength(1));
    expect(made[0]).toMatchObject({ seed: { desired: LIVE, enteredHome: false, room: ROOM }, connected: true });
    store.setPresentation({ mode: "waiting" });
    expect(made[0].presented).toEqual([{ mode: "waiting" }]);
  });

  it("loads the controller when the sheet is opened without a room", async () => {
    api.mockResolvedValue(null);
    const store = new RoomHostStore(1);
    store.connect();
    store.navigateTo(false);
    store.open();
    await vi.waitFor(() => expect(made).toHaveLength(1));
    expect(made[0].seed).toMatchObject({ desired: { mode: "waiting" }, room: null });
    expect(store.snapshot().opened).toBe(true);
  });
});
