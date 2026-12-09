import { Stack, Text } from "@mantine/core";
import { fill } from "../../../i18n/rich";
import { useI18n } from "../../../i18n";
import type { FeedStatus } from "../types";
import { ago } from "./ago";

/** What's happening right now, refreshed every few seconds — for debugging one's own side. */
export function FeedStatusPanel({ status }: { status: FeedStatus }) {
  const { t } = useI18n();
  const tf = t.app.feed;
  if (!status.enabled) return <Text>{tf.noToken}</Text>;
  const reason = (r: string) => tf.reasons[r] ?? r;
  const push = status.last_push;
  const what = push ? (push.playing ? [push.title, push.artist].filter(Boolean).join(" — ") : tf.paused) + (push.source ? ` (${push.source})` : "") : "";
  return (
    <Stack gap="2xs">
      <Text>{status.watching ? tf.watching : tf.notWatching}</Text>
      <Text>
        {fill(tf.receivers, { n: String(status.receivers) })} · {tf.webhook[status.webhook]}
        {status.webhook_detail ? ` (${status.webhook_detail})` : ""}
      </Text>
      {status.last_event ? (
        <Text>
          {fill(tf.lastEvent, { reason: reason(status.last_event.reason), ago: ago(tf, status.last_event.at) })}
          {status.last_event.delivered ? "" : tf.undelivered}
        </Text>
      ) : null}
      <Text>{push ? fill(tf.lastPush, { what, ago: ago(tf, push.at) }) : tf.noPush}</Text>
      <Text c="dimmed" size="sm">
        {fill(tf.usage, {
          used: String(status.month_fetches),
          budget: String(status.monthly_budget),
          hour: String(status.hour_fetches),
          left: String(status.hour_left),
          cap: String(status.hourly_cap),
        })}
      </Text>
      {status.not_responding ? <Text c="orange">{tf.notResponding}</Text> : null}
      {status.blocked ? <Text c="orange">{tf.blocked[status.blocked]}</Text> : null}
      {status.receiver_limited ? <Text c="orange">{tf.receiverLimited[status.receiver_limited]}</Text> : null}
    </Stack>
  );
}
