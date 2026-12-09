import { useState } from "react";
import { Button, Group, NumberInput, Text } from "@mantine/core";
import { OptionRow } from "../../../components/shared/OptionRow";
import { Section } from "../../../components/shared/Section";
import { useI18n } from "../../../i18n";
import { fill } from "../../../i18n/rich";
import { feedApi } from "../api/feedApi";
import type { FeedSettings } from "../types";
import { Choices } from "./Choices";

/** When fetches are sent (skip/paused checks, off by default) and the cost limits. */
export function FeedSchedule({ settings, onSaved }: { settings: FeedSettings; onSaved: (next: FeedSettings) => void }) {
  const { t } = useI18n();
  const tf = t.app.feed;
  const [budget, setBudget] = useState<number | string>(settings.monthly_budget);
  const [cap, setCap] = useState<number | string>(settings.hourly_cap);
  const [note, setNote] = useState<string | null>(null);

  const save = (patch: Parameters<typeof feedApi.saveSettings>[0]) =>
    feedApi
      .saveSettings(patch)
      .then((next) => {
        onSaved(next);
        setNote(tf.saved);
      })
      .catch((err: Error) => setNote(err.message));

  const off = `${tf.off} (${tf.recommended})`;
  const every = (n: number) => fill(tf.every, { n: String(n) });
  return (
    <>
      <Section title={tf.schedule} hint={tf.scheduleHint}>
        <Choices
          label={tf.skipCheck}
          value={settings.skip_check_s}
          options={[{ value: 0, label: off }, { value: 60, label: every(60) }, { value: 30, label: every(30) }]}
          onChange={(v) => save({ skip_check_s: v })}
        />
        <Choices
          label={tf.pausedCheck}
          value={settings.paused_check_s}
          options={[{ value: 0, label: off }, { value: 120, label: every(120) }, { value: 60, label: every(60) }]}
          onChange={(v) => save({ paused_check_s: v })}
        />
      </Section>
      <Section title={tf.limits} hint={tf.limitsHint}>
        <OptionRow label={tf.monthlyBudget}>
          <NumberInput aria-label={tf.monthlyBudget} w="field" min={0} max={100000} value={budget} onChange={setBudget} />
        </OptionRow>
        {Number(budget) > 0 ? (
          <Text size="sm" c="dimmed">
            {fill(tf.monthlyCost, { usd: (Number(budget) * 0.002).toFixed(2) })}
          </Text>
        ) : null}
        <OptionRow label={tf.hourlyCap}>
          <NumberInput aria-label={tf.hourlyCap} w="field" min={1} max={600} value={cap} onChange={setCap} />
        </OptionRow>
        <Group justify="space-between">
          <Text size="sm" c="dimmed">
            {note}
          </Text>
          <Button variant="default" onClick={() => save({ monthly_budget: Number(budget), hourly_cap: Number(cap) })}>
            {tf.save}
          </Button>
        </Group>
      </Section>
    </>
  );
}
