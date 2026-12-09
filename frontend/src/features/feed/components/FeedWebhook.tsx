import { useState } from "react";
import { Button, Group, Paper, Stack, Text, TextInput } from "@mantine/core";
import { CopyValue } from "../../../components/shared/CopyValue";
import { Section } from "../../../components/shared/Section";
import { useI18n } from "../../../i18n";
import { fill, rich } from "../../../i18n/rich";
import { feedApi } from "../api/feedApi";
import type { FeedSettings } from "../types";

/** The optional webhook: URL, signing secret (shown once), test, removal. */
export function FeedWebhook({ settings, onChanged }: { settings: FeedSettings; onChanged: () => void }) {
  const { t } = useI18n();
  const tf = t.app.feed;
  const [url, setUrl] = useState(settings.webhook_url);
  const [secret, setSecret] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);

  const run = (work: Promise<unknown>) => work.then(onChanged).catch((err: Error) => setNote(err.message));

  return (
    <Section title={tf.webhookTitle}>
      {/* Which way things go, before anything else: people couldn't tell. */}
      <Stack gap="2xs">
        <Text>{rich(tf.webhookOut)}</Text>
        <Text>{rich(tf.webhookIn)}</Text>
      </Stack>
      <Text c="dimmed">{tf.webhookWho}</Text>
      {settings.webhook_paused ? <Text c="orange">{tf.webhookPaused}</Text> : null}
      <TextInput label={tf.webhookUrl} value={url} placeholder="https://" onChange={(e) => setUrl(e.currentTarget.value)} />
      <Group>
        <Button
          onClick={() => {
            setNote(null);
            run(feedApi.saveWebhook(url).then((saved) => setSecret(saved.secret ?? null)));
          }}
        >
          {tf.webhookSave}
        </Button>
        {settings.webhook_url ? (
          <>
            <Button
              variant="default"
              onClick={() =>
                feedApi
                  .testWebhook()
                  .then((r) => setNote(fill(tf.testResult[r.ok ? "ok" : "failed"], { detail: r.detail })))
                  .catch((err: Error) => setNote(err.message))
              }
            >
              {tf.webhookTest}
            </Button>
            <Button
              variant="subtle"
              color="gray"
              onClick={() => {
                if (window.confirm(tf.webhookRotateConfirm)) run(feedApi.rotateSecret().then((r) => setSecret(r.secret)));
              }}
            >
              {tf.webhookRotate}
            </Button>
            <Button
              variant="subtle"
              color="gray"
              onClick={() => {
                setSecret(null);
                setUrl("");
                run(feedApi.removeWebhook());
              }}
            >
              {tf.webhookRemove}
            </Button>
          </>
        ) : null}
      </Group>
      {secret ? (
        <Paper withBorder p="md" radius="md">
          <Stack gap="xs">
            <Text>{tf.webhookSecret}</Text>
            <CopyValue value={secret} />
          </Stack>
        </Paper>
      ) : null}
      {note ? (
        <Text size="sm" c="dimmed">
          {note}
        </Text>
      ) : null}
    </Section>
  );
}
