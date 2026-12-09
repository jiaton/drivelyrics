import { afterEach, describe, expect, it, vi } from "vitest";
import { exchange, joinIssue, normalizeCode, RoomError, snapshotParser } from "./roomApi";

afterEach(() => vi.unstubAllGlobals());

describe("room wire", () => {
  it("accepts lowercase, spaces and hyphens but rejects ambiguous characters and paths", () => {
    expect(normalizeCode(" k7m-4xz ")).toBe("K7M4XZ");
    expect(normalizeCode("K7M4XO")).toBeNull();
    expect(normalizeCode("K7M/4XZ")).toBeNull();
    expect(normalizeCode("K7M4XZ7")).toBeNull();
  });

  it("sends raw codes only in the join body and refresh grants only in Authorization", async () => {
    const token = "fixture-only-grant";
    const fetch = vi.fn(async () => Response.json({ state: "active", grant: token, expires_at_ms: 1 }));
    vi.stubGlobal("fetch", fetch);
    const signal = new AbortController().signal;
    const grant = await exchange("K7M4XZ", signal);
    expect(grant).toEqual({ token });
    await exchange(grant!, signal);

    const [initial, renewal] = fetch.mock.calls as unknown as [string, RequestInit][];
    expect(initial[1].body).toBe('{"code":"K7M4XZ"}');
    expect((initial[1].headers as Headers).has("Authorization")).toBe(false);
    expect(renewal[1].body).toBe("{}");
    expect((renewal[1].headers as Headers).get("Authorization")).toBe(`Bearer ${token}`);
    for (const [path, request] of [initial, renewal]) {
      expect(path).toBe("/api/rooms/join");
      expect(request).toMatchObject({ referrerPolicy: "no-referrer", credentials: "omit", cache: "no-store", redirect: "error" });
    }
  });

  it("retains throttling guidance without an account reload", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 429, headers: { "Retry-After": "5" } })));
    await expect(exchange("K7M4XZ", new AbortController().signal)).rejects.toMatchObject({ status: 429, retryMs: 5000 });
  });

  it("parses split SSE frames, heartbeats and a terminal replacement", () => {
    const receive = vi.fn();
    const parse = snapshotParser(receive);
    parse(": keepalive\r\n\r\nevent: snap");
    parse('shot\r\ndata: {"revision": 1,\r\n');
    parse('data: "availability": "ready"}\r\n\r');
    expect(receive).not.toHaveBeenCalled();
    parse('\nevent: ignored\ndata: garbage\n\nevent: snapshot\ndata: {"revision": 2, "availability": "ended"}\n\n');
    expect(receive.mock.calls).toEqual([
      [{ revision: 1, availability: "ready" }],
      [{ revision: 2, availability: "ended" }],
    ]);
  });

  it("keeps trying a join the server didn't answer (a deploy), not one it refused", () => {
    expect(joinIssue(new TypeError("Failed to fetch"))).toBe("retrying");
    expect(joinIssue(new DOMException("timeout", "AbortError"))).toBe("retrying");
    expect(joinIssue(new RoomError(502))).toBe("retrying");
    expect(joinIssue(new RoomError(500))).toBe("retrying");
    expect(joinIssue(new RoomError(404))).toBe("invalid");
    expect(joinIssue(new RoomError(429, 600_000))).toBe("throttled");
    expect(joinIssue(new RoomError(422))).toBe("unreachable");
  });
});
