import { useState } from "react";
import { Anchor, Button, Container, Group, PasswordInput, Stack, Text, Title } from "@mantine/core";
import { fill } from "../../../i18n/rich";
import { useI18n } from "../../../i18n";
import { listenApi, type KeyStatus } from "../api/listenApi";

/** Each user brings their own AudD token (paid by them, like their own Spotify app). */
export function ListenKeySetup({ status, problem, onSaved }: { status: KeyStatus; problem: string | null; onSaved: (next: KeyStatus) => void }) {
  const { t } = useI18n();
  const tl = t.app.listen;
  const [token, setToken] = useState("");
  const [error, setError] = useState<string | null>(null);

  const save = () => {
    setError(null);
    listenApi
      .saveKey(token.trim())
      .then((next) => {
        setToken("");
        onSaved(next);
      })
      .catch((err: Error) => setError(err.message));
  };

  return (
    <Container size="xs" py="lg">
      <Stack>
        <Title order={3}>{tl.keyTitle}</Title>
        <Text c="dimmed">{tl.keyIntro}</Text>
        <Group>
          <Anchor href="https://dashboard.audd.io/" target="_blank" rel="noreferrer">
            {tl.keyLink}
          </Anchor>
        </Group>
        {problem ? <Text c="red">{problem}</Text> : null}
        {status.configured ? <Text>{fill(tl.keySaved, { hint: status.hint })}</Text> : null}
        <PasswordInput label={tl.keyLabel} autoComplete="off" value={token} onChange={(e) => setToken(e.currentTarget.value)} />
        <Group>
          <Button onClick={save} disabled={token.trim().length < 16}>
            {tl.keySave}
          </Button>
          {status.configured ? (
            <Button variant="subtle" color="gray" onClick={() => listenApi.removeKey().then(() => onSaved({ configured: false, hint: "" }))}>
              {tl.keyRemove}
            </Button>
          ) : null}
        </Group>
        {error ? <Text c="red">{error}</Text> : null}
        <Text size="sm" c="dimmed">
          {tl.privacy}
        </Text>
      </Stack>
    </Container>
  );
}
