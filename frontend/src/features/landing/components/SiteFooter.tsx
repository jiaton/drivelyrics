import { Anchor, Container, Divider, Group, Text } from "@mantine/core";
import { useI18n } from "../../../i18n";
import { DEVELOPER_GUIDE_URL } from "./GitHubLink";

export function SiteFooter() {
  const { t } = useI18n();
  return (
    <Container size="lg" w="100%" pb="xl">
      <Divider mb="lg" />
      <Group justify="space-between">
        <Text size="sm" c="dimmed">
          © {new Date().getFullYear()} {t.footer.rights}
        </Text>
        <Group gap="lg">
          <Anchor href={DEVELOPER_GUIDE_URL} target="_blank" rel="noreferrer" size="sm" c="dimmed">
            {t.footer.developers}
          </Anchor>
          <Anchor href="/privacy" size="sm" c="dimmed">
            {t.footer.privacy}
          </Anchor>
        </Group>
      </Group>
    </Container>
  );
}
