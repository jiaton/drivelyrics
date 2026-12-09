import type { ReactNode } from "react";

/** Where a kit screen shows LyricsView: fills the rest of the column, with the lyrics screen's own typography (theme/kit.css). */
export function LyricsArea({ children }: { children: ReactNode }) {
  return <div className="lyrics-area">{children}</div>;
}
