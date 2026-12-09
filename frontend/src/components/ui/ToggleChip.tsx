import { Button } from "@mantine/core";
import type { ReactNode } from "react";

/** An on/off chip in a screen's header (Translation, Jyutping): a white pill when on, like Spotify's filter chips. */
export function ToggleChip({ pressed, onClick, children, label }: { pressed: boolean; onClick: () => void; children: ReactNode; label?: string }) {
  return (
    <Button size="xs" variant={pressed ? "white" : "default"} color="dark" aria-pressed={pressed} aria-label={label} onClick={onClick}>
      {children}
    </Button>
  );
}
