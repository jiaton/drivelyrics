import { Modal, type ModalProps } from "@mantine/core";
import type { ReactNode } from "react";
import "./RoomInvitePanel.css";

export function RoomModal(props: ModalProps) {
  return <Modal size="31.25rem" padding="lg" overlayProps={{ backgroundOpacity: 0.75 }} {...props} />;
}

export function RoomInvitePanel({ label, code, children }: { label: string; code: string; children: ReactNode }) {
  return (
    <div className="room-invite-panel">
      <div className="room-invite-label">{label}</div>
      <div className="room-invite-code">{code}</div>
      {children}
    </div>
  );
}

export function RoomInviteQr({ url, label }: { url: string; label: string }) {
  return (
    <figure className="room-invite-qr">
      <img src={url} width={73} height={73} alt={label} />
      <figcaption aria-hidden>{label}</figcaption>
    </figure>
  );
}

export function RoomInviteLink({ children }: { children: ReactNode }) {
  return <code className="room-invite-link">{children}</code>;
}
