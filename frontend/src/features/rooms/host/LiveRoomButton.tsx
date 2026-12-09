import { RoomPill } from "../../../components/ui/RoomPill";
import { useI18n } from "../../../i18n";
import { useRoomController, useRoomCount } from "./RoomHostProvider";

export function LiveRoomButton() {
  const controller = useRoomController();
  const count = useRoomCount();
  const { t } = useI18n();
  if (!controller || count === null) return null;
  // A plain replace, not i18n/rich's fill: that would join the car's first load.
  return <RoomPill label={t.app.roomCount.replace("{count}", String(count))} onClick={controller.open} />;
}
