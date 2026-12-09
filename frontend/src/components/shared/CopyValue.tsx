import { Button, Code, CopyButton, Group } from "@mantine/core";
import { IconCheck, IconCopy } from "@tabler/icons-react";
import { useI18n } from "../../i18n";

/** A value to copy by hand (selectable) or with one tap: a redirect URI, a command, a token. */
export function CopyValue({ value, multiline = false }: { value: string; multiline?: boolean }) {
  const { t } = useI18n();
  return (
    <Group gap="xs" wrap="nowrap" align={multiline ? "flex-start" : "center"}>
      <Code block={multiline} flex={1} p="xs">
        {value}
      </Code>
      <CopyButton value={value}>
        {({ copied, copy }) => (
          <Button variant="default" size="sm" leftSection={copied ? <IconCheck size={16} /> : <IconCopy size={16} />} onClick={copy}>
            {copied ? t.app.spotify.copied : t.app.spotify.copy}
          </Button>
        )}
      </CopyButton>
    </Group>
  );
}
