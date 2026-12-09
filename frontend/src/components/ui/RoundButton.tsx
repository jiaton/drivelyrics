import { Button } from "@mantine/core";
import type { ReactNode } from "react";

/** The big round button that starts listening (/listen): the primary green, black label (autoContrast); pulses while busy. */
export function RoundButton({ busy, onClick, label, children }: { busy: boolean; onClick: () => void; label: string; children: ReactNode }) {
  return (
    <Button
      className="round-button"
      data-busy={busy || undefined}
      radius={1000}
      size="lg"
      aria-label={label}
      aria-busy={busy}
      onClick={busy ? undefined : onClick}
    >
      {children}
    </Button>
  );
}
