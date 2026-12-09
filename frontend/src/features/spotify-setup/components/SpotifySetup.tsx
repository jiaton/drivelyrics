import { useState, type ReactNode } from "react";
import { Anchor, Button, Group, List, Paper, PasswordInput, Stack, Text, TextInput, ThemeIcon, Title } from "@mantine/core";
import { IconBrandSpotify } from "@tabler/icons-react";
import { CopyValue } from "../../../components/shared/CopyValue";
import { LanguageChoice } from "../../../components/shared/LanguageChoice";
import { PageShell } from "../../../components/shared/PageShell";
import type { SpotifyStatus } from "../types";
import { useI18n } from "../../../i18n";
import { rich } from "../../../i18n/rich";
import { signOut } from "../../auth/api/useMe";
import type { User } from "../../auth/types";

function Step({ n, children }: { n: number; children: ReactNode }) {
  return (
    <List.Item
      icon={
        <ThemeIcon size="md" radius="xl">
          {n}
        </ThemeIcon>
      }
    >
      <Stack gap="xs">{children}</Stack>
    </List.Item>
  );
}

/**
 * Each person links their own Spotify Developer app: Spotify only lets an app in
 * development mode serve accounts its owner allow-lists by hand, so one shared app
 * can't take sign-ups. Best done on a computer or phone — not in the car.
 */
export function SpotifySetup({
  user,
  status,
  saveApp,
  removeApp,
  onDone,
  onUseFeed,
}: {
  user: User;
  status: SpotifyStatus;
  saveApp: (clientId: string, clientSecret: string) => Promise<void>;
  removeApp: () => Promise<void>;
  onDone: () => void;
  onUseFeed?: () => void;
}) {
  const { t } = useI18n();
  const ts = t.app.spotify;
  const [clientId, setClientId] = useState(status.client_id);
  const [secret, setSecret] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const result = new URLSearchParams(window.location.search).get("spotify") ?? "";

  const save = () => {
    setSaving(true);
    setError(null);
    saveApp(clientId.trim(), secret.trim())
      .then(() => setSecret(""))
      // The server's message for a malformed value is English; show ours instead.
      .catch((err: Error) => setError(err.message.includes("32-character") ? ts.badFormat : err.message))
      .finally(() => setSaving(false));
  };

  return (
    <PageShell size="sm">
      <Group justify="flex-end" gap="md">
        <Text size="sm" c="dimmed" truncate>
          {t.app.settings.signedInAs}{" "}
          <Text span c="bright">
            {user.email}
          </Text>
        </Text>
        <LanguageChoice size="xs" />
        <Button
          variant="subtle"
          color="gray"
          size="xs"
          onClick={() => {
            if (window.confirm(t.app.settings.signOutConfirm)) signOut();
          }}
        >
          {t.app.settings.signOut}
        </Button>
      </Group>
      <Group justify="space-between">
        <Title order={2}>{ts.title}</Title>
        <Button variant="subtle" color="gray" onClick={onDone}>
          {ts.backToLyrics}
        </Button>
      </Group>
      {ts.results[result] ? <Text c="red">{ts.results[result]}</Text> : null}
      <Text c="dimmed">{ts.intro}</Text>
      {onUseFeed ? (
        <Paper withBorder p="md" radius="md">
          <Stack gap="sm" align="flex-start">
            <Text c="dimmed">{rich(ts.orFeed)}</Text>
            <Button variant="default" onClick={onUseFeed}>
              {ts.setUpFeed}
            </Button>
          </Stack>
        </Paper>
      ) : null}

      <List spacing="lg" center={false}>
        <Step n={1}>
          <Text>
            {rich(ts.step1, {
              link: (
                <Anchor href="https://developer.spotify.com/dashboard" target="_blank" rel="noreferrer">
                  developer.spotify.com/dashboard
                </Anchor>
              ),
            })}
          </Text>
        </Step>
        <Step n={2}>
          <Text>{rich(ts.step2)}</Text>
          <CopyValue value={status.redirect_uri} />
          <Text>{rich(ts.step2b)}</Text>
        </Step>
        <Step n={3}>
          <Text>{rich(ts.step3)}</Text>
        </Step>
      </List>

      <TextInput label={ts.clientId} value={clientId} onChange={(e) => setClientId(e.currentTarget.value)} autoComplete="off" spellCheck={false} />
      <PasswordInput
        label={status.app_configured ? ts.clientSecretSaved : ts.clientSecret}
        value={secret}
        onChange={(e) => setSecret(e.currentTarget.value)}
        autoComplete="off"
        spellCheck={false}
      />
      {error ? <Text c="red">{error}</Text> : null}
      <Group>
        <Button onClick={save} loading={saving} disabled={!clientId.trim() || !secret.trim()} variant={status.app_configured ? "default" : "filled"}>
          {status.app_configured ? ts.update : ts.save}
        </Button>
        {status.app_configured ? (
          <Button
            leftSection={<IconBrandSpotify size={18} />}
            onClick={() => window.location.assign("/api/spotify/connect")}
            variant={status.connected ? "default" : "filled"}
          >
            {status.connected ? ts.reconnect : ts.connect}
          </Button>
        ) : null}
        {status.app_configured ? (
          <Button
            variant="subtle"
            color="gray"
            onClick={() => {
              if (window.confirm(ts.removeConfirm)) removeApp().then(() => (setClientId(""), setSecret("")));
            }}
          >
            {ts.remove}
          </Button>
        ) : null}
      </Group>
      {status.app_configured && !status.connected ? <Text c="dimmed">{rich(ts.step4)}</Text> : null}
      {status.connected ? <Text c="green">{ts.connected}</Text> : null}
    </PageShell>
  );
}
