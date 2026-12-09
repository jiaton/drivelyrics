import type { ReactNode } from "react";

/** The whole viewport, for whichever screen App shows (the lyrics screen is sized to it). */
export function AppFrame({ children }: { children: ReactNode }) {
  return <div style={{ height: "100vh" }}>{children}</div>;
}
