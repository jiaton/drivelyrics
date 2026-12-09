import { Box, FocusTrap, Group, Paper, TextInput, type TextInputProps } from "@mantine/core";
import { useClickOutside, useFocusReturn } from "@mantine/hooks";
import { useEffect, type ReactElement, type ReactNode } from "react";

export function RoomCodeInput(props: TextInputProps) {
  return <TextInput {...props} classNames={{ input: "room-guest-code" }} radius="md" />;
}

export function RoomGuestHeader({ children }: { children: ReactNode }) {
  return <Group component="header" className="room-guest-header" justify="space-between" wrap="nowrap" px="md" py="sm">{children}</Group>;
}

/** A panel under its button (timing, display). Hand-anchored rather than a Mantine
 *  Popover: Popover brings floating-ui (~10 kB gzip) into the shared kit chunk for
 *  these two panels alone. Closes on Escape or a tap outside; focus stays inside
 *  while open and goes back to the button after. */
export function RoomGuestPanel({ target, children, open, onClose, label }: {
  target: ReactElement;
  children: ReactNode;
  open: boolean;
  onClose: () => void;
  label: string;
}) {
  const ref = useClickOutside(() => { if (open) onClose(); });
  useFocusReturn({ opened: open });
  useEffect(() => {
    if (!open) return;
    const escape = (event: KeyboardEvent) => { if (event.key === "Escape") onClose(); };
    document.addEventListener("keydown", escape);
    return () => document.removeEventListener("keydown", escape);
  }, [open, onClose]);
  return (
    <Box ref={ref} className="room-guest-panel-anchor">
      {target}
      {open ? (
        <FocusTrap active>
          <Paper className="room-guest-panel" role="dialog" aria-label={label} w="roomGuestPanel" p="md" radius="lg" withBorder shadow="md">
            {children}
          </Paper>
        </FocusTrap>
      ) : null}
    </Box>
  );
}

export function RoomGuestLyrics({ children }: { children: ReactNode }) {
  return <section className="lyrics-area room-guest-lyrics">{children}</section>;
}
