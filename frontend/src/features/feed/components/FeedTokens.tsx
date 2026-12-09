import { useEffect, useState } from "react";
import { Button, Code, Divider, Group, Paper, Stack, Text, TextInput } from "@mantine/core";
import { CopyValue } from "../../../components/shared/CopyValue";
import { Section } from "../../../components/shared/Section";
import { fill, rich } from "../../../i18n/rich";
import { useI18n } from "../../../i18n";
import { SOURCE_URL } from "../../landing/components/GitHubLink";
import { feedApi } from "../api/feedApi";
import type { FeedTokenInfo } from "../types";
import { ago } from "./ago";

const CLIENT_URL = SOURCE_URL.replace("github.com", "raw.githubusercontent.com") + "/main/docs/feed/feed_client.py";

function commands(token: string) {
  const base = window.location.origin;
  const body = '{"playing": true, "title": "Bohemian Rhapsody", "artist": "Queen", "duration_ms": 354000, "position_ms": 0}';
  return {
    curl: `curl -sS ${base}/api/feed/v1/now-playing \\\n  -H "Authorization: Bearer ${token}" -H "Content-Type: application/json" \\\n  -d '${body}'`,
    client: `curl -fsSLO ${CLIENT_URL}\nDRIVELYRICS_BASE=${base} DRIVELYRICS_TOKEN=${token} \\\n  python3 feed_client.py --command "./read-player.sh"`,
  };
}

/** Create / list / revoke push tokens. A new token is shown once, with commands to try it. */
export function FeedTokens({ onChanged }: { onChanged: () => void }) {
  const { t } = useI18n();
  const tf = t.app.feed;
  const [tokens, setTokens] = useState<FeedTokenInfo[]>([]);
  const [name, setName] = useState(tf.tokenNameDefault);
  const [created, setCreated] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = () => feedApi.tokens().then(setTokens).catch((err: Error) => setError(err.message));
  useEffect(() => {
    load();
  }, []);

  const create = () => {
    setError(null);
    feedApi
      .createToken(name.trim() || tf.tokenNameDefault)
      .then((body) => {
        setCreated(body.token);
        load();
        onChanged();
      })
      .catch((err: Error) => setError(err.message));
  };

  const revoke = (token: FeedTokenInfo) => {
    if (!window.confirm(tf.revokeConfirm)) return;
    feedApi
      .revokeToken(token.id)
      .then(() => {
        load();
        onChanged();
      })
      .catch((err: Error) => setError(err.message));
  };

  const cmd = created ? commands(created) : null;
  return (
    <Section title={tf.tokens} hint={tf.tokensHint}>
      <Stack gap={0}>
        {tokens.map((token) => (
          <Stack key={token.id} gap={0}>
            <Group justify="space-between" wrap="nowrap" py="xs">
              <Stack gap="3xs">
                <Text>
                  {token.name} <Code>{token.prefix}…</Code>
                </Text>
                <Text size="sm" c="dimmed">
                  {fill(tf.tokenMeta, {
                    created: new Date(token.created_at * 1000).toLocaleDateString(),
                    used: token.last_used_at ? fill(tf.lastUsed, { ago: ago(tf, token.last_used_at) }) : tf.neverUsed,
                  })}
                </Text>
              </Stack>
              <Button variant="subtle" color="gray" onClick={() => revoke(token)}>
                {tf.revoke}
              </Button>
            </Group>
            <Divider />
          </Stack>
        ))}
      </Stack>
      {cmd && created ? (
        <Paper withBorder p="md" radius="md">
          <Stack gap="xs">
            <Text>{tf.newToken}</Text>
            <CopyValue value={created} />
            <Text size="sm" c="dimmed">
              {tf.tryIt}
            </Text>
            <CopyValue value={cmd.curl} multiline />
            <Text size="sm" c="dimmed">
              {rich(tf.runClient)}
            </Text>
            <CopyValue value={cmd.client} multiline />
          </Stack>
        </Paper>
      ) : null}
      <Group align="flex-end">
        <TextInput flex={1} miw="fieldLg" label={tf.tokenName} value={name} maxLength={40} onChange={(e) => setName(e.currentTarget.value)} />
        <Button onClick={create}>{tf.create}</Button>
      </Group>
      {error ? <Text c="red">{error}</Text> : null}
    </Section>
  );
}
