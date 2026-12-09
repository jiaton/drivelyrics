import { Group, Stack, Text } from "@mantine/core";

/**
 * One line of the lyrics picker's preview: its time (when timed), the text and its
 * translation. The line being sung now is marked by the preview's ticker setting
 * `data-current` on the element (no React render per tick); theme/kit.css colours it
 * with the theme's accent.
 */
export function PreviewLine({ index, time, text, translation }: { index: number; time?: string; text: string; translation?: string }) {
  return (
    <Group className="preview-line" data-line={index} gap="md" wrap="nowrap" align="baseline">
      {time !== undefined ? (
        <Text className="preview-line-time" size="xs" ff="monospace">
          {time}
        </Text>
      ) : null}
      <Stack gap={0}>
        <Text className="preview-line-text">{text}</Text>
        {translation ? (
          <Text className="preview-line-translation" size="sm">
            {translation}
          </Text>
        ) : null}
      </Stack>
    </Group>
  );
}
