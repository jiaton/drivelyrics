import {
  createContext, Suspense, useContext, useEffect, useLayoutEffect, useMemo, useRef, useSyncExternalStore,
  type ReactNode,
} from "react";
import { lazyKit } from "../../../components/ui/lazyKit";
import { useLocation } from "../../../lib/nav";
import type { LocalPresentation } from "./hostApi";
import { RoomHostStore, type RoomView } from "./roomHostStore";

const Context = createContext<RoomHostStore | null>(null);
const RoomSheet = lazyKit(() => import("./RoomSheet").then((module) => module.RoomSheet));

export function RoomHostProvider({ userId, children }: { userId: number; children: ReactNode }) {
  const controller = useMemo(() => new RoomHostStore(userId), [userId]);
  useEffect(() => controller.connect(), [controller]);

  return (
    <Context.Provider value={controller}>
      <RoomNavigation />
      {children}
      <RoomOverlay />
    </Context.Provider>
  );
}

export const useRoomController = () => useContext(Context);

const noop = () => undefined;
const subscribeNone = () => noop;

export function useRoomValue<T>(select: (state: RoomView | undefined) => T) {
  const controller = useRoomController();
  const get = () => select(controller?.snapshot());
  return useSyncExternalStore(controller?.subscribe ?? subscribeNone, get, get);
}

// The lyric screens subscribe to one boolean. Presence and invite UI can update
// independently of their renderers, including while the modal is open.
export const useRoomHosting = () => useRoomValue((state) => Boolean(state?.room?.lease));
export const useRoomExists = () => useRoomValue((state) => Boolean(state?.room));
export const useRoomCount = () => useRoomValue((state) => state?.room?.viewer_count ?? null);

export function useRoomPresentation(value: LocalPresentation | undefined, { preserveWhenMissing = false } = {}) {
  const controller = useRoomController();
  useEffect(() => {
    if (value || !preserveWhenMissing) controller?.setPresentation(value);
  }, [controller, preserveWhenMissing, value]);
}

function routeKey(location: string) {
  const [path, query] = location.split("?");
  return path === "/search" ? `/search/${new URLSearchParams(query).get("song") ?? ""}` : path;
}

function RoomNavigation() {
  const controller = useRoomController();
  const route = routeKey(useLocation());
  const prior = useRef(route);
  useLayoutEffect(() => {
    if (prior.current === route) return;
    prior.current = route;
    // Application/browser history navigation is intentional. A reload or pagehide
    // never sends this update. Home reports its effective source when it is ready.
    controller?.navigateTo(route === "/");
  }, [controller, route]);
  return null;
}

function RoomOverlay() {
  const opened = useRoomValue((state) => Boolean(state?.opened));
  return (
    <Suspense fallback={null}>
      {opened ? <RoomSheet /> : null}
    </Suspense>
  );
}
