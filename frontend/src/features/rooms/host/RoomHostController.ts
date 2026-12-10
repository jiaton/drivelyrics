import { api, ApiError } from "../../../lib/api";
import { retryable, TIMEOUT_MS } from "../../../lib/retry";
import { CURRENT, WAITING, inviteKey, isPlayable, type LocalPresentation, type RoomStatus } from "./hostApi";
import { HostClock } from "./hostClock";
import { readCode, saveCode } from "./hostStorage";
import { hostTab } from "./hostTab";
import type { Schema } from "../../../lib/schema";

type View = {
  room: RoomStatus | null;
  code: string | null;
  opened: boolean;
  busy: boolean;
  problem: boolean;
};
const EMPTY: View = { room: null, code: null, opened: false, busy: false, problem: false };
const RENEW_MS = 15_000;
const POLL_MS = 3_000;

export class RoomHostController {
  private view: View = EMPTY;
  private listeners = new Set<() => void>();
  private clock = new HostClock();
  private desired?: LocalPresentation;
  private sent?: LocalPresentation;
  private sequence = 0;
  private task?: Promise<boolean>;
  private interactive = false;
  private active = false;
  private generation = 0;
  private reading = false;
  private checked = false;
  private enteredHome = false;
  private renewedAt = 0;
  private timer?: ReturnType<typeof setTimeout>;

  /** `seed`: what the first-load store learnt before this module arrived (see roomHostStore). */
  constructor(private userId: number, seed: { desired?: LocalPresentation; enteredHome: boolean; room: RoomStatus | null }) {
    this.desired = seed.desired;
    this.enteredHome = seed.enteredHome;
    if (seed.room) this.accept(seed.room);
  }

  snapshot = () => this.view;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  private change(next: Partial<View>) {
    this.view = { ...this.view, ...next };
    for (const listener of this.listeners) listener();
  }

  connect() {
    this.active = true;
    const wake = () => { if (document.visibilityState === "visible") this.wake(); };
    const storage = (event: StorageEvent) => { if (event.key === inviteKey(this.userId)) this.wake(); };
    window.addEventListener("online", this.wake);
    window.addEventListener("pageshow", this.wake);
    window.addEventListener("storage", storage);
    document.addEventListener("visibilitychange", wake);
    this.wake();
    return () => {
      this.active = false;
      window.removeEventListener("online", this.wake);
      window.removeEventListener("pageshow", this.wake);
      window.removeEventListener("storage", storage);
      document.removeEventListener("visibilitychange", wake);
      clearTimeout(this.timer);
    };
  }

  open = () => {
    this.change({ opened: true, problem: false });
    this.wake();
  };

  close = () => this.change({ opened: false, problem: false });

  setPresentation = (value: LocalPresentation | undefined) => {
    const old = this.desired;
    // Re-rendering a live snapshot or viewer count leaves the selector unchanged.
    if (value === old || JSON.stringify(value) === JSON.stringify(old)) return;
    this.desired = value;
    void this.publish();
  };

  navigateTo(home: boolean) {
    this.enteredHome = home;
    this.setPresentation(home ? undefined : WAITING);
  }

  emptyHome() {
    if (this.enteredHome) this.setPresentation(WAITING);
  }

  hasSource = () => !!this.desired && this.desired.mode !== "waiting" && isPlayable(this.desired);

  private request<T>(path: string, method: string = "GET", json?: unknown) {
    return api<T>(path, { method, json, signal: AbortSignal.timeout(TIMEOUT_MS) });
  }

  private status = async () => this.request<RoomStatus | null>(`${CURRENT}?tab_id=${await hostTab()}`);

  private accept(room: RoomStatus | null, invite?: string) {
    const previous = this.view.room;
    const leaseChanged = room?.id !== previous?.id || room?.lease?.generation !== previous?.lease?.generation;
    if (leaseChanged) {
      this.sequence = room?.lease?.sequence ?? 0;
      this.sent = undefined;
      this.renewedAt = performance.now();
    }
    if (invite) saveCode(this.userId, room, invite);
    if (!room && previous) saveCode(this.userId, null);
    const sameCode = !!room && room.id === previous?.id && room.code_version === previous?.code_version;
    const code = invite ?? readCode(this.userId, room) ?? (sameCode ? this.view.code : null);
    this.change({ room, code });
  }

  private pollSoon() {
    clearTimeout(this.timer);
    if (this.active && (!this.checked || this.view.room || this.view.opened)) {
      this.timer = setTimeout(this.wake, POLL_MS);
    }
  }

  private wake = async () => {
    if (!this.active) return;
    this.pollSoon();
    if (this.reading || this.task) return;
    this.reading = true;
    const generation = this.generation;
    try {
      const room = await this.status();
      if (!this.active || this.generation !== generation) return;
      this.checked = true;
      const held = this.view.room?.lease;
      if (room && !room.lease && held && room.id === this.view.room?.id && room.can_resume) {
        // Our lease ran out while the server couldn't be reached (a deploy outlasting
        // it) and nobody took over: renew it as the same tab — the server checks the
        // generation — instead of silently no longer sharing what this screen shows.
        await this.mutate(async () => {
          const body: Schema<"RoomLeaseRequest"> = { tab_id: await hostTab(), generation: held.generation, takeover: false };
          const next = await this.request<RoomStatus>(`${CURRENT}/lease`, "POST", body);
          this.renewedAt = performance.now();
          this.accept(next);
        });
        return;
      }
      this.accept(room);
      if (room?.lease && performance.now() - this.renewedAt >= RENEW_MS) {
        await this.mutate(async () => {
          const body: Schema<"RoomLeaseRequest"> = { tab_id: await hostTab(), generation: room.lease!.generation, takeover: false };
          const next = await this.request<RoomStatus>(`${CURRENT}/lease`, "POST", body);
          this.renewedAt = performance.now();
          this.accept(next);
        });
      }
    } catch {
      // The last count/code remains available through a brief loss of connection.
    } finally {
      this.reading = false;
      this.pollSoon();
      void this.publish();
    }
  };

  private mutate(run: () => Promise<void>) {
    if (this.task || !this.active) return Promise.resolve(false);
    this.generation++;
    const task = (async () => {
      try {
        await run();
        return true;
      } catch (error) {
        let lost = false;
        if (error instanceof ApiError && [404, 409, 410].includes(error.status)) {
          const held = this.view.room?.lease;
          try {
            const room = await this.status();
            // Another screen of the owner's took over (or the lease is gone): this tab is
            // an observer now, which the sheet shows with "Take over here" — not an error.
            lost = error.status === 409 && !!held && !!room && !room.lease;
            this.accept(room);
          } catch { /* retry on the usual schedule */ }
        }
        if (this.interactive || (!retryable(error) && !lost)) this.change({ problem: true });
        return false;
      } finally {
        this.task = undefined;
        this.pollSoon();
      }
    })();
    this.task = task;
    return task;
  }

  private async act(run: () => Promise<void>) {
    if (this.interactive) return false;
    this.interactive = true;
    this.change({ busy: true, problem: false });
    try {
      await this.task;
      return await this.mutate(run);
    } finally {
      this.interactive = false;
      this.change({ busy: false });
      void this.publish();
    }
  }

  private async fence(): Promise<Schema<"RoomFence">> {
    const lease = this.view.room?.lease;
    if (!lease) throw new Error("Room control required");
    this.sequence = Math.max(this.sequence, lease.sequence) + 1;
    return { tab_id: await hostTab(), generation: lease.generation, sequence: this.sequence };
  }

  private publish = async () => {
    const value = this.desired;
    if (!this.view.room?.lease || this.task || this.reading || this.interactive || !value || this.sent === value) return;
    // An expired local anchor must not overwrite a still-valid server presentation.
    if (!isPlayable(value)) return;
    const ok = await this.mutate(async () => {
      const presentation = await this.clock.toWire(value);
      if (this.desired !== value || (!isPlayable(value) && presentation.mode === "waiting")) return;
      const json: Schema<"RoomPresentationUpdate"> = { ...await this.fence(), presentation };
      this.accept(await this.request<RoomStatus>(`${CURRENT}/presentation`, "PATCH", json));
      this.sent = value;
    });
    if (ok && this.desired !== value) void this.publish();
  };

  start = async (alias: string) => {
    await this.act(async () => {
      if (!this.checked) {
        this.accept(await this.status());
        this.checked = true;
      }
      if (this.view.room) return;
      const value = this.desired;
      if (!value || value.mode === "waiting") throw new Error("Room source required");
      const presentation = await this.clock.toWire(value);
      if (presentation.mode === "waiting" || !this.desired || this.desired.mode === "waiting") {
        throw new Error("Room source required");
      }
      const body: Schema<"RoomStart"> = { tab_id: await hostTab(), alias: alias.trim() || null, presentation };
      const result = await this.request<Schema<"RoomInvite">>("/api/rooms", "POST", body);
      this.accept(result.room, result.code);
      this.sent = value;
    });
  };

  /**
   * "Take over here": only ever on a tap. Takes the lease even while another tab or
   * device of the owner's still holds it (that one becomes an observer at its next
   * status poll or write); nothing in this class calls it by itself, so two screens
   * never pass the room back and forth.
   */
  takeOver = async () => {
    await this.act(async () => {
      const body: Schema<"RoomLeaseRequest"> = { tab_id: await hostTab(), takeover: true };
      this.accept(await this.request<RoomStatus>(`${CURRENT}/lease`, "POST", body));
    });
  };

  rotate = () => this.act(async () => {
    const result = await this.request<Schema<"RoomInvite">>(`${CURRENT}/rotate`, "POST", await this.fence());
    this.accept(result.room, result.code);
  });

  end = () => this.act(async () => {
    await this.request<void>(CURRENT, "DELETE", await this.fence());
    this.accept(null);
    this.close();
  });
}
