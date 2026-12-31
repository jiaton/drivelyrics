import type { ReactNode } from "react";
import { Accordion, ActionIcon, Anchor, Badge, Button, Code, Container, Group, Paper, SimpleGrid, Stack, Text, ThemeIcon, Title, type MantineSize } from "@mantine/core";
import { IconArrowRight, IconCheck, IconUsers } from "@tabler/icons-react";
import { QrCode } from "../../../components/ui/QrCode";
import { useI18n } from "../../../i18n";
import { usePairing } from "../../auth/api/usePairing";
import { SignInOptions } from "../../auth/components/SignInOptions";
import type { Me } from "../../auth/types";
import { HA_HACS_URL, HA_REPO_URL, SOURCE_URL } from "./GitHubLink";
import { LyricsDemo } from "./LyricsDemo";
import { SiteFooter } from "./SiteFooter";
import { SiteHeader } from "./SiteHeader";
import { useRoomText } from "../../rooms/i18n";

function formatCode(code: string) {
  return `${code.slice(0, 3)} ${code.slice(3)}`;
}

/** A translation chooses its own line breaks ("\n" in the string). */
function Lines({ text }: { text: string }) {
  return text.split("\n").map((line, i) => (
    <span key={i}>
      {i > 0 ? <br /> : null}
      {line}
    </span>
  ));
}

/** One of the landing page's bands. */
function Band({ id, children, size = "lg" }: { id?: string; children: ReactNode; size?: MantineSize }) {
  return (
    <Container id={id} size={size} w="100%" py="xl">
      {children}
    </Container>
  );
}

/**
 * The signed-out front page — and the car's sign-in screen: the pairing QR sits in the
 * hero, so a car opening drivelyrics.com can be signed in from a phone without scrolling
 * or typing. (Hidden on phone-sized screens: a phone is the device that scans.)
 */
export function Landing({ me, onSignedIn }: { me: Me; onSignedIn: () => void }) {
  const { t } = useI18n();
  const roomText = useRoomText();
  const { pairing } = usePairing(onSignedIn);
  const signin = new URLSearchParams(window.location.search).get("signin");
  const canSignIn = me.google_enabled || me.github_enabled || me.email_enabled || me.dev_login;

  return (
    <>
      <SiteHeader>
        {/* On phones the label would squeeze the brand onto several lines: the icon alone, same name. */}
        <ActionIcon component="a" href="/r" variant="light" size="lg" hiddenFrom="xs" aria-label={roomText.guest.title} title={roomText.guest.title}>
          <IconUsers size={18} />
        </ActionIcon>
        <Button component="a" href="/r" variant="light" size="xs" visibleFrom="xs" leftSection={<IconUsers size={16} />}>
          {roomText.guest.title}
        </Button>
        <Anchor href="#how" c="dimmed" size="sm" visibleFrom="md">
          {t.nav.howItWorks}
        </Anchor>
        {canSignIn ? (
          <Button component="a" href="#signin" size="xs" visibleFrom="xs">
            {t.nav.signIn}
          </Button>
        ) : null}
      </SiteHeader>

      <Band>
        <SimpleGrid cols={{ base: 1, md: 2 }} spacing="xl" verticalSpacing="xl">
          <Stack gap="lg" justify="center">
            <Group>
              <Badge variant="default" size="lg" tt="none" fw={400}>
                {t.hero.eyebrow}
              </Badge>
            </Group>
            <Title order={1}>
              <Lines text={t.hero.title} />
            </Title>
            <Text size="lg" c="dimmed" maw="measure">
              {t.hero.subtitle}
            </Text>
            {signin === "failed" ? <Text c="red">{t.hero.signinFailed}</Text> : null}
            {signin === "conflict" ? <Text c="red">{t.hero.signinConflict}</Text> : null}
            <Stack id="signin" gap="sm">
              <SignInOptions me={me} onSignedIn={onSignedIn} />
            </Stack>
            <Paper withBorder radius="lg" p="md" maw="measure" visibleFrom="xs">
              <Group wrap="nowrap" align="center">
                <QrCode svg={pairing?.qr_svg ?? null} label={t.hero.pairTitle} />
                <Stack gap="2xs">
                  <Text fw={600}>{t.hero.pairTitle}</Text>
                  <Text size="sm" c="dimmed">
                    {t.hero.pairBody}
                  </Text>
                  <Text size="sm" c="dimmed">
                    {t.hero.pairOr}
                  </Text>
                  <Group>
                    <Code fz="lg" c="bright">
                      {pairing ? formatCode(pairing.code) : "··· ···"}
                    </Code>
                  </Group>
                </Stack>
              </Group>
            </Paper>
          </Stack>
          <Stack justify="center">
            <LyricsDemo />
          </Stack>
        </SimpleGrid>
      </Band>

      <Band>
        <Paper withBorder radius="xl" p={{ base: "lg", md: "xl" }}>
          <Stack gap="lg">
            <Title order={2}>{t.privacyBand.title}</Title>
            <Text size="lg" c="dimmed" maw="measureLg">
              {t.privacyBand.lead}
            </Text>
            <SimpleGrid cols={{ base: 1, md: 2 }} spacing="xl" verticalSpacing="lg">
              {t.privacyBand.items.map((item, i) => (
                <Group key={i} wrap="nowrap" align="flex-start" gap="md">
                  <ThemeIcon radius="xl" size="md">
                    <IconCheck size={16} />
                  </ThemeIcon>
                  <Stack gap="2xs">
                    <Title order={4}>{item.title}</Title>
                    <Text c="dimmed">{item.body}</Text>
                    <Anchor href={item.code ? `${SOURCE_URL}/blob/main/${item.code}` : SOURCE_URL} target="_blank" rel="noreferrer" size="sm">
                      <Group gap="2xs">
                        {t.privacyBand.code}
                        <IconArrowRight size={14} />
                      </Group>
                    </Anchor>
                  </Stack>
                </Group>
              ))}
            </SimpleGrid>
            <Group>
              <Anchor href="/privacy" c="bright">
                <Group gap="2xs">
                  {t.footer.privacy}
                  <IconArrowRight size={16} />
                </Group>
              </Anchor>
            </Group>
          </Stack>
        </Paper>
      </Band>

      <Band id="how">
        <Stack gap="xl">
          <Title order={2}>{t.steps.title}</Title>
          <SimpleGrid cols={{ base: 1, md: 3 }}>
            {t.steps.items.map((s, i) => (
              <Paper key={i} withBorder radius="lg" p="lg">
                <Stack gap="sm">
                  <ThemeIcon radius="xl" size="lg">
                    {i + 1}
                  </ThemeIcon>
                  <Title order={4}>{s.title}</Title>
                  <Text c="dimmed">{s.body}</Text>
                </Stack>
              </Paper>
            ))}
          </SimpleGrid>
        </Stack>
      </Band>

      <Band id="home-assistant">
        <Paper withBorder radius="xl" p={{ base: "lg", md: "xl" }}>
          <Stack gap="lg">
            <Group>
              <Badge variant="default" size="lg" tt="none" fw={400}>
                {t.homeAssistant.eyebrow}
              </Badge>
            </Group>
            <Title order={2}>{t.homeAssistant.title}</Title>
            <Text size="lg" c="dimmed" maw="measureLg">
              {t.homeAssistant.lead}
            </Text>
            <SimpleGrid cols={{ base: 1, md: 2 }} spacing="xl" verticalSpacing="lg">
              {t.homeAssistant.points.map((point, i) => (
                <Stack key={i} gap="2xs">
                  <Title order={4}>{point.title}</Title>
                  <Text c="dimmed">{point.body}</Text>
                </Stack>
              ))}
            </SimpleGrid>
            <Group>
              <Button component="a" href={HA_HACS_URL} target="_blank" rel="noreferrer" size="md">
                {t.homeAssistant.install}
              </Button>
              <Button component="a" href={HA_REPO_URL} target="_blank" rel="noreferrer" size="md" variant="default">
                {t.homeAssistant.more}
              </Button>
            </Group>
          </Stack>
        </Paper>
      </Band>

      <Band>
        <Stack gap="xl">
          <Title order={2}>{t.features.title}</Title>
          <SimpleGrid cols={{ base: 1, md: 3 }}>
            {t.features.items.map((f, i) => (
              <Paper key={i} withBorder radius="lg" p="lg">
                <Stack gap="xs">
                  <Title order={4}>{f.title}</Title>
                  <Text c="dimmed">{f.body}</Text>
                </Stack>
              </Paper>
            ))}
          </SimpleGrid>
        </Stack>
      </Band>

      <Band size="sm">
        <Stack gap="lg">
          <Title order={2}>{t.faq.title}</Title>
          <Accordion variant="default">
            {t.faq.items.map((f, i) => (
              <Accordion.Item key={i} value={String(i)}>
                <Accordion.Control>
                  <Text fw={500}>{f.q}</Text>
                </Accordion.Control>
                <Accordion.Panel>
                  <Text c="dimmed">{f.a}</Text>
                </Accordion.Panel>
              </Accordion.Item>
            ))}
          </Accordion>
        </Stack>
      </Band>

      {canSignIn ? (
        <Band>
          <Stack align="center" gap="lg" pb="xl">
            <Title order={2} ta="center">
              {t.cta.title}
            </Title>
            <Button component="a" href="#signin" size="lg">
              {t.cta.button}
            </Button>
          </Stack>
        </Band>
      ) : null}

      <SiteFooter />
    </>
  );
}
