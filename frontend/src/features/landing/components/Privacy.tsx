import { Anchor, Container, Group, Stack, Text, Title } from "@mantine/core";
import { IconArrowLeft } from "@tabler/icons-react";
import { useI18n } from "../../../i18n";
import { SiteFooter } from "./SiteFooter";
import { SiteHeader } from "./SiteHeader";
import { useRoomText } from "../../rooms/i18n";

/** /privacy — public, linked from the footer and from Google's OAuth consent screen. */
export function Privacy() {
  const { t } = useI18n();
  // Rooms' section lives with rooms' (lazy) text; it goes after "Who else is involved".
  const roomPrivacy = useRoomText().privacy;
  const sections = [...t.privacy.sections.slice(0, 3), roomPrivacy, ...t.privacy.sections.slice(3)];
  return (
    <>
      <SiteHeader />
      <Container size="sm" py="xl">
        <Stack gap="md">
          <Title order={1} size="h2">
            {t.privacy.title}
          </Title>
          <Text c="dimmed">{t.privacy.updated}</Text>
          {sections.map((s) => (
            <Stack key={s.h} gap="xs" mt="md">
              <Title order={3}>{s.h}</Title>
              {s.p.map((p, i) => (
                <Text key={i} c="dimmed" lh="xl">
                  {p}
                </Text>
              ))}
            </Stack>
          ))}
          <Anchor href="/" mt="md">
            <Group gap="2xs">
              <IconArrowLeft size={18} />
              {t.privacy.back}
            </Group>
          </Anchor>
        </Stack>
      </Container>
      <SiteFooter />
    </>
  );
}
