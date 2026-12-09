import { Button } from "@mantine/core";
import { IconUsers } from "@tabler/icons-react";
import { useI18n } from "../../../i18n";
import { fill } from "../../../i18n/rich";
import { useRoomController, useRoomCount } from "./RoomHostProvider";
import { useRoomText } from "../i18n";

export function RoomHostButton({ canStart = false, onOpen }: { canStart?: boolean; onOpen?: () => void }) {
  const controller = useRoomController();
  const count = useRoomCount();
  const { t } = useI18n();
  const room = useRoomText().host;
  if (!controller || (count === null && !canStart)) return null;
  return (
    <Button size="sm" leftSection={<IconUsers size={16} />} onClick={() => {
      controller.open();
      onOpen?.();
    }}>
      {count === null ? room.start : fill(t.app.roomCount, { count: String(count) })}
    </Button>
  );
}
