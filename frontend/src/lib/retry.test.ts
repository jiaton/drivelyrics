import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QUIET_MS, retryLoad, TIMEOUT_MS } from "./retry";

// The test environment is node: stand in for the browser's window/document/fetch.
type Reply = "offline" | "hang" | number;
let replies: Reply[];
let fetchMock: ReturnType<typeof vi.fn>;
let win: EventTarget & { location: { assign: ReturnType<typeof vi.fn> } };
let doc: EventTarget & { visibilityState: string };

function response(status: number, body: unknown = { ok: status }) {
  return { status, ok: status >= 200 && status < 300, json: async () => body } as Response;
}

beforeEach(() => {
  vi.useFakeTimers();
  replies = [];
  fetchMock = vi.fn((_path: string, init: RequestInit) => {
    const next = replies.length ? replies.shift()! : 200;
    if (next === "offline") return Promise.reject(new TypeError("Failed to fetch"));
    if (next === "hang") {
      return new Promise((_, reject) => init.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError"))));
    }
    return Promise.resolve(response(next));
  });
  win = Object.assign(new EventTarget(), { location: { assign: vi.fn() } });
  doc = Object.assign(new EventTarget(), { visibilityState: "visible" });
  vi.stubGlobal("fetch", fetchMock);
  vi.stubGlobal("window", win);
  vi.stubGlobal("document", doc);
  vi.stubGlobal("localStorage", { getItem: () => null, setItem() {}, removeItem() {} });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function start(path = "/api/x") {
  const onValue = vi.fn();
  const onError = vi.fn();
  const stop = retryLoad(path, {}, { onValue, onError });
  return { onValue, onError, stop };
}

describe("retryLoad", () => {
  it("answers at once when the network is there", async () => {
    const { onValue, onError } = start();
    await vi.advanceTimersByTimeAsync(0);
    expect(onValue).toHaveBeenCalledWith({ ok: 200 });
    expect(onError).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("retries network errors with backoff (1, 2, 4, 8, 15 s) and stops after a success", async () => {
    replies = ["offline", "offline", "offline", "offline", "offline", "offline"];
    const { onValue } = start();
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    for (const [wait, calls] of [[1000, 2], [2000, 3], [4000, 4], [8000, 5], [15_000, 6], [15_000, 7]] as const) {
      await vi.advanceTimersByTimeAsync(wait - 1);
      expect(fetchMock).toHaveBeenCalledTimes(calls - 1);
      await vi.advanceTimersByTimeAsync(1);
      expect(fetchMock).toHaveBeenCalledTimes(calls);
    }
    expect(onValue).toHaveBeenCalledTimes(1); // the 7th call got a 200
    await vi.advanceTimersByTimeAsync(60_000);
    expect(fetchMock).toHaveBeenCalledTimes(7);
  });

  it("reports an error only after QUIET_MS of failures, and keeps retrying", async () => {
    replies = Array(20).fill("offline");
    const { onError, onValue } = start();
    await vi.advanceTimersByTimeAsync(QUIET_MS - 1);
    expect(onError).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(onError).toHaveBeenCalledTimes(1);
    replies = [];
    await vi.advanceTimersByTimeAsync(15_000);
    expect(onValue).toHaveBeenCalledTimes(1);
  });

  it("never reports anything when the network comes back within QUIET_MS", async () => {
    replies = ["offline", "offline", "offline", "offline"]; // 0, 1, 3, 7 s; 15 s answers
    const { onError, onValue } = start();
    await vi.advanceTimersByTimeAsync(10_000);
    replies = []; // network back
    window.dispatchEvent(new Event("online"));
    await vi.advanceTimersByTimeAsync(0);
    expect(onValue).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(onError).not.toHaveBeenCalled();
  });

  it("counts a request that never answers as failed (timeout) and retries it", async () => {
    replies = ["hang"];
    const { onValue } = start();
    await vi.advanceTimersByTimeAsync(TIMEOUT_MS);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1000);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(onValue).toHaveBeenCalledTimes(1);
  });

  it("retries 5xx and 429 but not other 4xx", async () => {
    replies = [502, 429];
    const a = start();
    await vi.advanceTimersByTimeAsync(3000);
    expect(a.onValue).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(3);

    fetchMock.mockClear();
    replies = [404];
    const b = start();
    await vi.advanceTimersByTimeAsync(0);
    expect(b.onError).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("does not retry a 401: api() sends the page to sign-in and clears the cache", async () => {
    const removeItem = vi.fn();
    vi.stubGlobal("localStorage", { "cache:me": "{}", getItem: () => null, setItem() {}, removeItem });
    replies = [401];
    const { onError } = start("/api/preferences");
    await vi.advanceTimersByTimeAsync(0);
    expect(onError).toHaveBeenCalledTimes(1);
    expect(win.location.assign).toHaveBeenCalledWith("/");
    expect(removeItem).toHaveBeenCalledWith("cache:me");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("tries at once when the browser comes online or the page becomes visible", async () => {
    replies = ["offline", "offline", "offline"];
    start();
    await vi.advanceTimersByTimeAsync(3500); // calls at 0, 1, 3 s; next due at 7 s
    expect(fetchMock).toHaveBeenCalledTimes(3);
    window.dispatchEvent(new Event("online"));
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchMock).toHaveBeenCalledTimes(4); // the 4th answers 200
  });

  it("visibilitychange to visible triggers a retry; hidden doesn't", async () => {
    replies = ["offline", "offline"];
    start();
    await vi.advanceTimersByTimeAsync(0);
    doc.visibilityState = "hidden";
    document.dispatchEvent(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    doc.visibilityState = "visible";
    document.dispatchEvent(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("does not start a second request while one is on its way", async () => {
    replies = ["hang"];
    start();
    await vi.advanceTimersByTimeAsync(0);
    window.dispatchEvent(new Event("online"));
    window.dispatchEvent(new Event("pageshow"));
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("stop() (unmount) ends timers, listeners and ignores a late answer", async () => {
    replies = ["offline", "offline"];
    const { stop, onValue, onError } = start();
    await vi.advanceTimersByTimeAsync(0);
    stop();
    await vi.advanceTimersByTimeAsync(60_000);
    window.dispatchEvent(new Event("online"));
    document.dispatchEvent(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(onError).not.toHaveBeenCalled();

    fetchMock.mockClear();
    replies = []; // an answer already on its way when stopped
    const late = start();
    late.stop();
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(late.onValue).not.toHaveBeenCalled();
    expect(onValue).not.toHaveBeenCalled();
  });
});
