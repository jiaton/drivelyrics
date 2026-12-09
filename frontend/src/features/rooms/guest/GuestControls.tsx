import { ActionIcon, Button, Divider, Group, Stack, Switch, Text } from "@mantine/core";
import { IconAdjustmentsHorizontal, IconClock, IconMinus, IconPlus, IconX } from "@tabler/icons-react";
import { useState } from "react";
import { RoomGuestPanel } from "../../../components/ui/RoomGuestLayout";
import { useI18n } from "../../../i18n";
import { stepOffset, SYNC_LIMIT_MS } from "../../now-playing/lib/syncOffset";
import { useRoomText } from "../i18n";

export type Display = { translation: boolean; jyutping: boolean; delta: number };

export function GuestControls({ baseline, display, onChange, available }: {
  baseline: number;
  display: Display;
  onChange: (patch: Partial<Display>) => void;
  available: { translation: boolean; jyutping: boolean };
}) {
  const { lang } = useI18n();
  const copy = useRoomText().guest;
  const [panel, setPanel] = useState<"timing" | "display" | null>(null);
  const close = () => setPanel(null);
  const { delta } = display;
  const total = baseline + delta;
  const seconds = (ms: number) => {
    const sign = ms > 0 ? "+" : ms < 0 ? "−" : "";
    return lang === "zh" ? `${sign}${Math.abs(ms) / 1000} 秒` : `${sign}${Math.abs(ms) / 1000} s`;
  };
  const toggle = (next: typeof panel) => setPanel(panel === next ? null : next);
  const dismiss = <ActionIcon aria-label={copy.close} variant="subtle" color="gray" onClick={close}><IconX size={16} aria-hidden /></ActionIcon>;
  return (
    <Group gap="2xs" wrap="nowrap">
      <RoomGuestPanel open={panel === "timing"} onClose={close} label={copy.timing} target={
        <ActionIcon size="lg" aria-label={copy.timing} title={copy.timing} radius="xl"
          variant={panel === "timing" ? "light" : "subtle"} color={panel === "timing" || delta ? "green" : "gray"}
          onClick={() => toggle("timing")}>
          <IconClock size={20} aria-hidden />
        </ActionIcon>
      }>
        <Stack gap="xs">
          <Group justify="space-between" wrap="nowrap"><Text fw={600}>{copy.timing}</Text>{dismiss}</Group>
          <Stack gap="2xs">
            <Group justify="space-between"><Text size="sm" c="dimmed">{copy.baseline}</Text><Text size="sm">{seconds(baseline)}</Text></Group>
            <Group justify="space-between"><Text size="sm" c="dimmed">{copy.adjustment}</Text><Text size="sm">{seconds(delta)}</Text></Group>
          </Stack>
          <Divider />
          <Group justify="space-between" wrap="nowrap">
            <ActionIcon size="lg" variant="default" radius="xl" aria-label={copy.stepLater} disabled={delta <= -SYNC_LIMIT_MS} onClick={() => onChange({ delta: stepOffset(delta, -1) })}>
              <IconMinus size={20} aria-hidden />
            </ActionIcon>
            <Stack gap={0} align="center" aria-live="polite">
              <Text fw={700} c="green.3">{seconds(total)}</Text>
              <Text size="xs" c="dimmed" ta="center">{total > 0 ? copy.earlier : total < 0 ? copy.later : copy.onTime}</Text>
            </Stack>
            <ActionIcon size="lg" variant="default" radius="xl" aria-label={copy.stepEarlier} disabled={delta >= SYNC_LIMIT_MS} onClick={() => onChange({ delta: stepOffset(delta, 1) })}>
              <IconPlus size={20} aria-hidden />
            </ActionIcon>
          </Group>
          <Divider />
          <Group justify="space-between">
            <Text size="xs" c="dimmed">{copy.step}</Text>
            <Button size="xs" variant="subtle" color="gray" onClick={() => onChange({ delta: 0 })} disabled={!delta}>{copy.reset}</Button>
          </Group>
        </Stack>
      </RoomGuestPanel>
      <RoomGuestPanel open={panel === "display"} onClose={close} label={copy.display} target={
        <ActionIcon size="lg" aria-label={copy.displaySettings} title={copy.displaySettings} radius="xl"
          variant={panel === "display" ? "light" : "subtle"} color={panel === "display" ? "green" : "gray"}
          onClick={() => toggle("display")}>
          <IconAdjustmentsHorizontal size={20} aria-hidden />
        </ActionIcon>
      }>
        <Stack gap="sm">
          <Group justify="space-between" wrap="nowrap"><Text fw={600}>{copy.display}</Text>{dismiss}</Group>
          <Text size="xs" c="dimmed">{copy.displayHint}</Text>
          {available.translation
            ? <Switch label={copy.translation} checked={display.translation} onChange={(event) => onChange({ translation: event.currentTarget.checked })} />
            : null}
          {available.translation && available.jyutping ? <Divider /> : null}
          {available.jyutping
            ? <Switch label={copy.jyutping} checked={display.jyutping} onChange={(event) => onChange({ jyutping: event.currentTarget.checked })} />
            : null}
          {!available.translation && !available.jyutping ? <Text size="sm" c="dimmed">{copy.noAnnotations}</Text> : null}
        </Stack>
      </RoomGuestPanel>
    </Group>
  );
}
