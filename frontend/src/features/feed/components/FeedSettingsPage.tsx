import { useCallback, useEffect, useState } from "react";
import { Anchor, Button, Group, List, Text } from "@mantine/core";
import { IconExternalLink } from "@tabler/icons-react";
import { BackButton } from "../../../components/shared/BackButton";
import { PageShell } from "../../../components/shared/PageShell";
import { Section } from "../../../components/shared/Section";
import { rich } from "../../../i18n/rich";
import { useI18n } from "../../../i18n";
import { navigate } from "../../../lib/nav";
import { HA_HACS_URL, HA_REPO_URL, SOURCE_URL } from "../../landing/components/GitHubLink";
import type { Sources, SourceName } from "../../now-playing/api/useSources";
import { feedApi } from "../api/feedApi";
import type { FeedSettings, FeedStatus } from "../types";
import { FeedSchedule } from "./FeedSchedule";
import { FeedStatusPanel } from "./FeedStatusPanel";
import { FeedTokens } from "./FeedTokens";
import { FeedWebhook } from "./FeedWebhook";

const STATUS_EVERY_MS = 3000;
const DOCS_URL = `${SOURCE_URL}/blob/main/docs/feed.md`;
const HA_ADD_URL = "https://my.home-assistant.io/redirect/config_flow_start/?domain=drivelyrics";

/**
 * /feed: the now-playing feed — tokens, when fetches are sent, limits, the optional
 * webhook, and a live status for debugging one's own side. Best done on a computer.
 */
export function FeedSettingsPage({
  sources,
  onSourcesChanged,
  selectSource,
}: {
  sources: Sources;
  onSourcesChanged: () => void;
  selectSource: (source: SourceName) => Promise<void>;
}) {
  const { t } = useI18n();
  const tf = t.app.feed;
  const [status, setStatus] = useState<FeedStatus | null>(null);
  const [settings, setSettings] = useState<FeedSettings | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadStatus = useCallback(() => {
    feedApi.status().then(setStatus).catch((err: Error) => setError(err.message));
  }, []);
  const loadSettings = useCallback(() => {
    feedApi.settings().then(setSettings).catch((err: Error) => setError(err.message));
  }, []);

  useEffect(() => {
    loadStatus();
    loadSettings();
    const id = window.setInterval(loadStatus, STATUS_EVERY_MS);
    return () => window.clearInterval(id);
  }, [loadStatus, loadSettings]);

  const changed = () => {
    loadStatus();
    loadSettings();
    onSourcesChanged();
  };

  const back = (
    <Group justify="space-between">
      <BackButton label={tf.back} onClick={() => navigate("/")} />
      <Anchor href={DOCS_URL} target="_blank" rel="noreferrer">
        {tf.docs}
      </Anchor>
    </Group>
  );

  return (
    <PageShell size="sm" title={tf.title} back={back}>
      <Text c="dimmed">{rich(tf.intro)}</Text>
      {sources.feed_enabled ? (
        sources.effective === "feed" ? (
          <Text c="green">{tf.sourceOn}</Text>
        ) : (
          <Group justify="space-between">
            <Text c="dimmed">{tf.sourceOff}</Text>
            <Button variant="default" onClick={() => selectSource("feed").catch((err: Error) => setError(err.message))}>
              {tf.useFeed}
            </Button>
          </Group>
        )
      ) : null}
      {error ? <Text c="red">{error}</Text> : null}
      <Section title={tf.haTitle} hint={rich(tf.haIntro)}>
        <List type="ordered" spacing="xs">
          <List.Item>
            <Anchor href={HA_HACS_URL} target="_blank" rel="noreferrer">
              {tf.haInstall}
            </Anchor>{" "}
            <Text span c="dimmed">
              {tf.haInstallNote}
            </Text>
          </List.Item>
          <List.Item>
            <Anchor href={HA_ADD_URL} target="_blank" rel="noreferrer">
              {tf.haAdd}
            </Anchor>{" "}
            <Text span c="dimmed">
              {tf.haAddNote}
            </Text>
          </List.Item>
        </List>
        <Group>
          <Anchor href={HA_REPO_URL} target="_blank" rel="noreferrer">
            <Group gap="2xs">
              {tf.haMore}
              <IconExternalLink size={16} />
            </Group>
          </Anchor>
        </Group>
      </Section>
      <Section title={tf.status}>{status ? <FeedStatusPanel status={status} /> : null}</Section>
      <FeedTokens onChanged={changed} />
      {settings ? <FeedSchedule settings={settings} onSaved={setSettings} /> : null}
      {settings ? <FeedWebhook settings={settings} onChanged={changed} /> : null}
    </PageShell>
  );
}
