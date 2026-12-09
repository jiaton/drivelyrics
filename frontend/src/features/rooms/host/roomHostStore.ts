import { api } from "../../../lib/api";
import { TIMEOUT_MS } from "../../../lib/retry";
import { CURRENT, WAITING, inviteKey, type LocalPresentation, type RoomStatus } from "./hostApi";
import { hostTab } from "./hostTab";
import type { RoomHostController } from "./RoomHostController";

export type RoomView = {
  room: RoomStatus | null;
  code: string | null;
  opened: boolean;
  busy: boolean;
  problem: boolean;
};
const EMPTY: RoomView = { room: null, code: null, opened: false, busy: false, problem: false };

/**
 * The part of hosting that is on the first load. Most screens never host, so the
 * controller (lease, fencing, clock, publishing) and the room UI load only once a room
 * exists — one GET /api/rooms/current per page load finds out — or the room sheet is
 * opened. Until then this only remembers what the screen shows, and hands it over.
 */
export class RoomHostStore {
  controller: RoomHostController | null = null;
  private loading?: Promise<RoomHostController>;
  private view: RoomView = EMPTY;
  private listeners = new Set<() => void>();
  private desired?: LocalPresentation;
  private enteredHome = false;
  private active = false;
  private probing = false;
  private disconnect?: () => void;

  constructor(private userId: number) {}

  snapshot = (): RoomView => this.controller?.snapshot() ?? this.view;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };
  private emit = () => { for (const listener of this.listeners) listener(); };

  connect() {
    this.active = true;
    const visible = () => { if (document.visibilityState === "visible") void this.probe(); };
    const storage = (event: StorageEvent) => { if (event.key === inviteKey(this.userId)) void this.probe(); };
    window.addEventListener("online", this.probe);
    window.addEventListener("pageshow", this.probe);
    window.addEventListener("storage", storage);
    document.addEventListener("visibilitychange", visible);
    void this.probe();
    return () => {
      this.active = false;
      window.removeEventListener("online", this.probe);
      window.removeEventListener("pageshow", this.probe);
      window.removeEventListener("storage", storage);
      document.removeEventListener("visibilitychange", visible);
      this.disconnect?.();
      this.disconnect = undefined;
    };
  }

  /** Is there a room? Asked on load and when the page comes back, until the controller takes over. */
  private probe = async () => {
    if (!this.active || this.controller || this.loading || this.probing) return;
    this.probing = true;
    try {
      const room = await api<RoomStatus | null>(`${CURRENT}?tab_id=${await hostTab()}`, { signal: AbortSignal.timeout(TIMEOUT_MS) });
      if (room && this.active) {
        this.view = { ...this.view, room };
        this.emit();
        await this.load().catch(() => undefined); // the next probe tries again
      }
    } catch {
      // Offline: asked again on online/pageshow/visibility.
    } finally {
      this.probing = false;
    }
  };

  load(): Promise<RoomHostController> {
    this.loading ??= import("./RoomHostController").then(({ RoomHostController }) => {
      const controller = new RoomHostController(this.userId, {
        desired: this.desired, enteredHome: this.enteredHome, room: this.view.room,
      });
      controller.subscribe(this.emit);
      this.controller = controller;
      if (this.active) this.disconnect = controller.connect();
      this.emit();
      return controller;
    }).catch((error: unknown) => {
      this.loading = undefined;
      throw error;
    });
    return this.loading;
  }

  open = () => {
    void this.load().then((controller) => controller.open(), () => undefined);
  };

  setPresentation = (value: LocalPresentation | undefined) => {
    if (this.controller) this.controller.setPresentation(value);
    else this.desired = value;
  };

  navigateTo(home: boolean) {
    if (this.controller) return this.controller.navigateTo(home);
    this.enteredHome = home;
    this.desired = home ? undefined : WAITING;
  }

  emptyHome() {
    if (this.controller) return this.controller.emptyHome();
    if (this.enteredHome) this.desired = WAITING;
  }
}
