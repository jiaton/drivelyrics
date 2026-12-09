import { Button, type ButtonProps } from "@mantine/core";
import type { ReactNode } from "react";

/**
 * One answer to a question step (the picker's "were those the wrong song?"): full width
 * and one size up (lg) — long labels that decide something, easier to hit in the car.
 * Elsewhere buttons keep the theme's md.
 */
export function ChoiceButton({ children, onClick, ...props }: Omit<ButtonProps, "size" | "fullWidth"> & { children: ReactNode; onClick: () => void }) {
  return (
    <Button {...props} size="lg" fullWidth onClick={onClick}>
      {children}
    </Button>
  );
}
