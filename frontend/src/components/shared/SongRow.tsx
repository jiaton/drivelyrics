import type { ReactNode } from "react";
import { Badge, Group, NavLink, Stack, Text, ThemeIcon } from "@mantine/core";
import { IconCheck } from "@tabler/icons-react";

/** One song in a list (search results, the lyrics picker): title, artists · album (and an
 *  optional note under them), duration, source. */
export function SongRow({
  title,
  subtitle,
  duration,
  durationNote,
  note,
  source,
  tag,
  highlightSource = false,
  selected = false,
  disabled = false,
  onClick,
}: {
  title: string;
  subtitle: string;
  duration: string;
  /** e.g. "(+39s)" against the track's own length; red when `durationOff`. */
  durationNote?: ReactNode;
  /** A line of its own under the subtitle (e.g. the picker's red "Lyrics end at 2:10"),
   *  so the title keeps its width on a phone. */
  note?: ReactNode;
  source: string;
  /** A short mark beside the source, e.g. "No timing". */
  tag?: string;
  highlightSource?: boolean;
  selected?: boolean;
  disabled?: boolean;
  onClick: () => void;
}) {
  return (
    <NavLink
      onClick={onClick}
      disabled={disabled}
      active={selected}
      variant="light"
      noWrap
      label={title}
      description={
        note ? (
          <Stack gap={0}>
            <Text inherit truncate>
              {subtitle}
            </Text>
            {note}
          </Stack>
        ) : (
          subtitle
        )
      }
      leftSection={
        <ThemeIcon variant="transparent" size="sm">
          {selected ? <IconCheck size={18} /> : null}
        </ThemeIcon>
      }
      rightSection={
        <Stack gap="2xs" align="flex-end">
          <Group gap="2xs" wrap="nowrap">
            <Text size="sm" c="dimmed">
              {duration}
            </Text>
            {durationNote}
          </Group>
          <Group gap="2xs" wrap="nowrap">
            {tag ? (
              <Badge variant="outline" color="gray" size="sm">
                {tag}
              </Badge>
            ) : null}
            <Badge variant="light" color={highlightSource ? "green" : "gray"} size="sm">
              {source}
            </Badge>
          </Group>
        </Stack>
      }
    />
  );
}
