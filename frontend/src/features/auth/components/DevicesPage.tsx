import { useCallback, useEffect, useState } from "react";
import { Button, Divider, Group, Stack, Text } from "@mantine/core";
import { BackButton } from "../../../components/shared/BackButton";
import { PageShell } from "../../../components/shared/PageShell";
import { useI18n } from "../../../i18n";
import { fill } from "../../../i18n/rich";
import { navigate } from "../../../lib/nav";
import { listSessions, signOutEverywhere, signOutSession } from "../api/sessions";
import type { SessionInfo } from "../types";

/** /devices: every browser signed in to this account; sign one out, or all of them. */
export function DevicesPage() {
  const { t, lang } = useI18n();
  const td = t.app.devices;
  const [sessions, setSessions] = useState<SessionInfo[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    listSessions()
      .then((body) => setSessions(body.sessions))
      .catch((err: Error) => setError(err.message));
  }, []);
  useEffect(load, [load]);

  const date = (seconds: number) =>
    new Date(seconds * 1000).toLocaleDateString(lang === "zh" ? "zh-CN" : "en", { year: "numeric", month: "short", day: "numeric" });

  return (
    <PageShell title={td.title} back={<BackButton label={td.back} onClick={() => navigate("/")} />}>
      <Text c="dimmed">{td.intro}</Text>
      {error ? <Text c="red">{error}</Text> : null}
      <Stack gap={0}>
        {sessions?.map((s) => (
          <Stack key={s.id} gap={0}>
            <Group justify="space-between" wrap="nowrap" py="sm">
              <Stack gap="3xs">
                <Text>
                  {s.device || td.unknown}
                  {s.current ? (
                    <Text span c="green" size="sm">
                      {" "}
                      · {td.thisDevice}
                    </Text>
                  ) : null}
                </Text>
                <Text size="sm" c="dimmed">
                  {fill(td.signedIn, { via: td.via[s.via] ?? s.via, date: date(s.created_at) })} · {fill(td.lastUsed, { date: date(s.last_seen_at) })}
                </Text>
              </Stack>
              {s.current ? null : (
                <Button variant="default" onClick={() => signOutSession(s.id).then(load, (err: Error) => setError(err.message))}>
                  {td.signOut}
                </Button>
              )}
            </Group>
            <Divider />
          </Stack>
        ))}
      </Stack>
      {sessions ? (
        <Group>
          <Button
            variant="outline"
            color="red"
            onClick={() => {
              if (window.confirm(td.everywhereConfirm)) signOutEverywhere().catch((err: Error) => setError(err.message));
            }}
          >
            {td.everywhere}
          </Button>
        </Group>
      ) : null}
    </PageShell>
  );
}
