import { useEffect, useState } from "react";
import { ActionIcon, Badge, Box, Group, Loader, Stack, Text, UnstyledButton } from "@mantine/core";
import { IconChevronDown, IconChevronUp } from "@tabler/icons-react";
import { SongRow } from "../../../components/shared/SongRow";
import { ApiError } from "../../../lib/api";
import { formatDuration } from "../../../lib/format";
import { useI18n } from "../../../i18n";
import { fetchSong } from "../api/search";
import { previewLines, type PreviewLine } from "../lib/preview";
import type { SearchHit } from "../types";

/**
 * One search result: tapping the row opens the song; the chevron beside it shows its first
 * few sung lines underneath (fetched only then, through the same cache the opened song uses).
 */
export function SearchResult({
  hit,
  source,
  expanded,
  onToggle,
  onOpen,
}: {
  hit: SearchHit;
  /** The source's display name. */
  source: string;
  expanded: boolean;
  onToggle: () => void;
  onOpen: () => void;
}) {
  const { t } = useI18n();
  const ts = t.app.search;
  return (
    <Stack gap={0}>
      <Group gap="2xs" wrap="nowrap">
        <Box flex={1} miw={0}>
          <SongRow
            title={hit.name}
            subtitle={`${hit.artists.join(", ")}${hit.album ? ` · ${hit.album}` : ""}`}
            duration={formatDuration(hit.duration_ms)}
            source={source}
            tag={hit.synced ? undefined : t.app.noTimingTag}
            highlightSource={hit.source === "netease"}
            onClick={onOpen}
          />
        </Box>
        <ActionIcon
          variant={expanded ? "light" : "subtle"}
          color="gray"
          size="xl"
          radius="xl"
          aria-expanded={expanded}
          aria-label={expanded ? ts.hidePreview : ts.preview}
          title={expanded ? ts.hidePreview : ts.preview}
          onClick={onToggle}
        >
          {expanded ? <IconChevronUp size={22} /> : <IconChevronDown size={22} />}
        </ActionIcon>
      </Group>
      {expanded ? <Preview hit={hit} onOpen={onOpen} /> : null}
    </Stack>
  );
}

type PreviewState = { lines: PreviewLine[]; synced: boolean } | { error: string } | null;

/** The first sung lines, translation under each; tapping them opens the song too. */
function Preview({ hit, onOpen }: { hit: SearchHit; onOpen: () => void }) {
  const { t } = useI18n();
  const ts = t.app.search;
  const [state, setState] = useState<PreviewState>(null);

  useEffect(() => {
    let cancelled = false;
    fetchSong(hit.source, hit.song_id)
      .then((data) => !cancelled && setState({ lines: previewLines(data, 4, { title: hit.name, artists: hit.artists }), synced: data.synced }))
      .catch((err: Error) => !cancelled && setState({ error: err instanceof ApiError && err.status === 422 ? ts.previewNone : ts.previewFailed }));
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hit.source, hit.song_id]);

  if (!state) {
    return (
      <Group gap="xs" pl="rowText" py="xs" aria-live="polite">
        <Loader size="xs" color="gray" />
        <Text size="sm" c="dimmed">
          {ts.previewLoading}
        </Text>
      </Group>
    );
  }
  if ("error" in state || state.lines.length === 0) {
    return (
      <Text size="sm" c="dimmed" pl="rowText" py="xs" aria-live="polite">
        {"error" in state ? state.error : ts.previewNone}
      </Text>
    );
  }
  return (
    <UnstyledButton onClick={onOpen} pl="rowText" pr="md" py="xs" aria-label={`${ts.openSong}: ${hit.name}`}>
      <Stack gap="2xs">
        {!state.synced ? (
          <Group>
            <Badge variant="outline" color="gray" size="sm">
              {t.app.noTimingTag}
            </Badge>
          </Group>
        ) : null}
        {state.lines.map((line, i) => (
          <Box key={`${line.t}:${i}`}>
            <Text size="sm">{line.text}</Text>
            {line.translation ? (
              <Text size="xs" c="dimmed">
                {line.translation}
              </Text>
            ) : null}
          </Box>
        ))}
      </Stack>
    </UnstyledButton>
  );
}
