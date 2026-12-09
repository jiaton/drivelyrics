import type { ReactNode } from "react";
import { Button, Group, Paper, SimpleGrid, Stack, Table, Text, Title } from "@mantine/core";
import { IconRefresh } from "@tabler/icons-react";
import { PageShell } from "../../../components/shared/PageShell";
import { useStats } from "../api/useStats";
import type { TrackRow } from "../types";

function ago(ts: number | null) {
  if (!ts) return "—";
  const s = Date.now() / 1000 - ts;
  if (s < 90) return "just now";
  if (s < 5400) return `${Math.round(s / 60)} min ago`;
  if (s < 129600) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86400)} d ago`;
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <Stack gap="xs">
      <Title order={4}>{title}</Title>
      {children}
    </Stack>
  );
}

function StatsTable({ head, rows }: { head: string[]; rows: ReactNode[][] }) {
  return (
    <Table.ScrollContainer minWidth={0}>
      <Table fz="sm" verticalSpacing="2xs" horizontalSpacing="sm" withRowBorders>
        <Table.Thead>
          <Table.Tr>
            {head.map((h) => (
              <Table.Th key={h} c="dimmed" fw={400}>
                {h}
              </Table.Th>
            ))}
          </Table.Tr>
        </Table.Thead>
        <Table.Tbody>
          {rows.map((r, i) => (
            <Table.Tr key={i}>
              {r.map((c, j) => (
                <Table.Td key={j}>{c}</Table.Td>
              ))}
            </Table.Tr>
          ))}
        </Table.Tbody>
      </Table>
    </Table.ScrollContainer>
  );
}

const Dim = ({ children }: { children: ReactNode }) => (
  <Text span c="dimmed" inherit>
    {children}
  </Text>
);

function trackRows(rows: TrackRow[], withBy: boolean) {
  return rows.map((r) => [r.title, <Dim>{r.artist}</Dim>, r.detail, ...(withBy ? [r.by ?? "—"] : []), <Dim>{ago(r.at)}</Dim>]);
}

/** Owner-only numbers: who uses it, what the lyrics lookups cost and miss. (English only, like the rest of /admin.) */
export function AdminStats() {
  const { stats, error, refresh } = useStats();
  const c = stats?.counters ?? {};
  const served = (c.cached ?? 0) + (c.searched ?? 0);
  const shown = Object.entries(c).filter(([k]) => k.startsWith("shown:"));
  const errors = Object.entries(c).filter(([k]) => k.startsWith("error:"));

  const header = (
    <Group justify="space-between">
      <Title order={2}>Stats</Title>
      <Group gap="xs">
        <Button variant="default" leftSection={<IconRefresh size={18} />} onClick={refresh}>
          Refresh
        </Button>
        <Button variant="subtle" color="gray" onClick={() => window.location.assign("/")}>
          Back to lyrics
        </Button>
      </Group>
    </Group>
  );

  return (
    <PageShell size="md" back={header}>
      {error ? <Text c="red">{error}</Text> : null}
      {!stats ? null : (
        <>
          <SimpleGrid cols={{ base: 2, sm: 4 }}>
            {[
              ["Users", stats.users.length],
              ["Online now", `${stats.pollers_running} (${stats.screens_open} screens)`],
              ["Database", `${(stats.db_bytes / 1024 / 1024).toFixed(2)} MB`],
              ["Cache hit rate", served ? `${Math.round(((c.cached ?? 0) / served) * 100)}% of ${served}` : "—"],
            ].map(([label, value]) => (
              <Paper key={String(label)} withBorder radius="md" p="md">
                <Text size="sm" c="dimmed">
                  {label}
                </Text>
                <Text fz="xl" fw={600}>
                  {value}
                </Text>
              </Paper>
            ))}
          </SimpleGrid>

          <Section title="Users">
            <StatsTable
              head={["Email", "Role", "Joined", "Last seen", "Sessions", "Spotify", "Lyrics source", "Translation", "Screens open"]}
              rows={stats.users.map((u) => [
                u.email,
                u.role,
                ago(u.created_at),
                ago(u.last_seen_at),
                u.sessions,
                u.spotify_connected ? "connected" : u.spotify_app ? "app only" : "—",
                u.lyrics_source,
                u.show_translation ? "on" : "off",
                u.screens_open || "",
              ])}
            />
          </Section>

          <Section title={`Lyrics since restart (${ago(stats.counters_since)})`}>
            <StatsTable
              head={["Lookups from cache", "Lookups that searched", "Shown by source", "Provider errors", "Picks"]}
              rows={[
                [
                  c.cached ?? 0,
                  c.searched ?? 0,
                  shown.map(([k, v]) => `${k.slice(6)} ${v}`).join(" · ") || "—",
                  errors.map(([k, v]) => `${k.slice(6)} ${v}`).join(" · ") || "none",
                  c.picks ?? 0,
                ],
              ]}
            />
          </Section>

          <Section title="Matches by source (all time)">
            <StatsTable
              head={["Source", "Matched", "Not found", "Corrected by hand", "Marked wrong"]}
              rows={stats.sources.map((s) => [s.source, s.tracks_matched, s.tracks_not_found, s.corrections, s.marked_wrong])}
            />
            <Text size="sm" c="dimmed">
              Personal source choices (only affect their owner): {stats.personal_source_pins}
            </Text>
          </Section>

          <Section title="No lyrics found (newest first)">
            {stats.not_found.length ? <StatsTable head={["Title", "Artist", "Sources looked in", "When"]} rows={trackRows(stats.not_found, false)} /> : <Dim>None.</Dim>}
          </Section>

          <Section title="Hand-picked corrections (newest first)">
            {stats.recent_picks.length ? <StatsTable head={["Title", "Artist", "Pick", "By", "When"]} rows={trackRows(stats.recent_picks, true)} /> : <Dim>None.</Dim>}
          </Section>

          <Section title="Tables">
            <StatsTable head={["Table", "Rows"]} rows={stats.tables.map((t) => [t.name, t.rows])} />
          </Section>
        </>
      )}
    </PageShell>
  );
}
