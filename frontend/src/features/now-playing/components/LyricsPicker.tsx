import { useEffect, useMemo, useState } from "react";
import { Badge, Box, Button, Divider, Group, Modal, ScrollArea, Stack, Text } from "@mantine/core";
import { SongRow } from "../../../components/shared/SongRow";
import { useI18n } from "../../../i18n";
import { fill } from "../../../i18n/rich";
import { chooseCandidate, useCandidates } from "../api/useCandidates";
import type { LyricsData } from "../api/useLyrics";
import type { Candidate, TrackRef } from "../types";
import { formatDuration } from "../../../lib/format";
import { fetchSong } from "../../search/api/search";
import { ChoiceButton } from "../../../components/ui/ChoiceButton";
import { PreviewLine } from "../../../components/ui/PreviewLine";
import { endsWellBefore, lyricsEnd, playbackPosition } from "../lib/playbackPosition";
import { usePreviewFollow, type PreviewClock } from "./usePreviewFollow";

/**
 * "Wrong lyrics?" — every plausible match from every source, best first. Tapping one
 * shows its lyrics first (a title alone often can't tell two versions apart); the pick
 * is made from there.
 * - A pick from the source being shown corrects that source's match, for everyone.
 * - A pick from the other source first asks whether the shown lyrics were the wrong song:
 *   yes → that source is skipped for this track for everyone; no → it's only this
 *   reader's preference for this track (people pick just to get NetEase's translation).
 * With `clock` (the lyrics screen's), a timed preview opens at — and follows — the line
 * being sung now, so it can be compared with what is heard.
 */
export function LyricsPicker({
  track,
  shownSource,
  clock,
  onChosen,
  onClose,
}: {
  track: TrackRef;
  shownSource: string; // "" when nothing was shown
  clock?: PreviewClock;
  onChosen: (data: LyricsData) => void;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const tp = t.app.picker;
  const { candidates, error } = useCandidates(track);
  const [busy, setBusy] = useState<string | null>(null);
  const [chooseError, setChooseError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<Candidate | null>(null);
  const [previewing, setPreviewing] = useState<Candidate | null>(null);
  // When each previewed candidate's timed lyrics end: the list then says so for one the
  // song has already played well past (no extra requests — only what was opened).
  const [lyricsEnds, setLyricsEnds] = useState<Record<string, number>>({});

  const submit = (c: Candidate, wrongSource?: string) => {
    setConfirming(null);
    setBusy(`${c.source}:${c.song_id}`);
    setChooseError(null);
    chooseCandidate(track, c, wrongSource)
      .then(onChosen)
      .catch((err: Error) => setChooseError(err.message))
      .finally(() => setBusy(null));
  };

  const choose = (c: Candidate) => {
    setPreviewing(null);
    if (shownSource && c.source !== shownSource) setConfirming(c);
    else submit(c);
  };

  const label = (source: string) => t.app.sourceNames[source] ?? source;
  const shownLabel = label(shownSource);

  const title = (
    <Stack gap="3xs">
      <Text fw={600} size="lg">
        {tp.title}
      </Text>
      <Text size="sm" c="dimmed">
        {track.title} — {track.artist} · {formatDuration(track.durationMs)}
      </Text>
    </Stack>
  );

  return (
    <Modal opened onClose={onClose} title={title} size="xl" closeButtonProps={{ "aria-label": tp.close }}>
      {confirming ? (
        <Stack>
          <Text>{fill(tp.wrongQuestion, { source: shownLabel })}</Text>
          <ChoiceButton onClick={() => submit(confirming, shownSource)}>{fill(tp.wrongYes, { source: shownLabel })}</ChoiceButton>
          <ChoiceButton variant="default" onClick={() => submit(confirming)}>
            {fill(tp.wrongNo, { source: label(confirming.source) })}
          </ChoiceButton>
          <ChoiceButton variant="subtle" color="gray" onClick={() => setConfirming(null)}>
            {tp.back}
          </ChoiceButton>
        </Stack>
      ) : previewing ? (
        <Preview
          candidate={previewing}
          trackId={track.trackId}
          clock={clock}
          sourceLabel={label(previewing.source)}
          onLoaded={(data) => {
            const key = `${previewing.source}:${previewing.song_id}`;
            const end = lyricsEnd(data.lines, data.synced);
            if (end !== null) setLyricsEnds((ends) => ({ ...ends, [key]: end }));
          }}
          onUse={() => choose(previewing)}
          onBack={() => setPreviewing(null)}
        />
      ) : (
        <Stack>
          {error || chooseError ? <Text c="red">{error ?? chooseError}</Text> : null}
          {candidates === null && !error ? <Text c="dimmed">{tp.searching}</Text> : null}
          {candidates?.length === 0 ? <Text c="dimmed">{tp.nothingFound}</Text> : null}
          {candidates?.length ? (
            <ScrollArea.Autosize mah="55vh">
              <Stack gap="3xs">
                {candidates.map((c) => {
                  const key = `${c.source}:${c.song_id}`;
                  return (
                    <CandidateRow
                      key={key}
                      candidate={c}
                      track={track}
                      lyricsEndMs={lyricsEnds[key]}
                      clock={clock}
                      sourceLabel={busy === key ? tp.loading : label(c.source)}
                      disabled={busy !== null}
                      onOpen={() => setPreviewing(c)}
                    />
                  );
                })}
              </Stack>
            </ScrollArea.Autosize>
          ) : null}
          <Divider />
          <Text size="sm" c="dimmed">
            {shownSource ? fill(tp.footerShown, { source: shownLabel }) : tp.footerNone}
          </Text>
        </Stack>
      )}
    </Modal>
  );
}

function CandidateRow({
  candidate: c,
  track,
  lyricsEndMs,
  clock,
  sourceLabel,
  disabled,
  onOpen,
}: {
  candidate: Candidate;
  track: TrackRef;
  lyricsEndMs?: number;
  clock?: PreviewClock;
  sourceLabel: string;
  disabled: boolean;
  onOpen: () => void;
}) {
  const { t } = useI18n();
  const off = c.duration_ms != null && track.durationMs != null ? Math.round((c.duration_ms - track.durationMs) / 1000) : null;
  // Read once per render: the hint only needs to be right when the list is shown.
  const endsAt = endsWellBefore(lyricsEndMs, playbackPosition(clock?.nowPlayingRef.current, track.trackId, performance.now(), clock?.syncOffsetMs ?? 0));
  return (
    <SongRow
      title={c.name}
      subtitle={`${c.artists.join(", ")}${c.album ? ` · ${c.album}` : ""}`}
      duration={formatDuration(c.duration_ms)}
      durationNote={
        off || endsAt !== null ? (
          <>
            {off ? (
              <Text size="sm" c={Math.abs(off) > 3 ? "red" : "dimmed"}>
                ({off > 0 ? "+" : ""}
                {off}s)
              </Text>
            ) : null}
            {endsAt !== null ? (
              <Text size="sm" c="red">
                {fill(t.app.picker.lyricsEnd, { time: formatDuration(endsAt) })}
              </Text>
            ) : null}
          </>
        ) : null
      }
      source={sourceLabel}
      tag={c.synced ? undefined : t.app.noTimingTag}
      highlightSource={c.source === "netease"}
      selected={c.selected}
      disabled={disabled}
      onClick={onOpen}
    />
  );
}

/**
 * A candidate's lyrics, read before picking it. Fetched like a search result's (cached,
 * and it touches no track's match). Timed lyrics open at the line being sung now and
 * follow it until the reader scrolls; "Now" brings it back.
 */
function Preview({
  candidate,
  trackId,
  clock,
  sourceLabel,
  onLoaded,
  onUse,
  onBack,
}: {
  candidate: Candidate;
  trackId: string;
  clock?: PreviewClock;
  sourceLabel: string;
  onLoaded: (data: LyricsData) => void;
  onUse: () => void;
  onBack: () => void;
}) {
  const { t } = useI18n();
  const tp = t.app.picker;
  const [data, setData] = useState<LyricsData | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    fetchSong(candidate.source, candidate.song_id)
      .then((d) => {
        if (!live) return;
        setData(d);
        onLoaded(d);
      })
      .catch((err: Error) => live && setError(err.message === "that song has no lyrics" ? tp.noSynced : err.message));
    return () => {
      live = false;
    };
    // onLoaded is a fresh closure each render; the fetch is per candidate.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [candidate, tp.noSynced]);

  // Blank lines are left out; the follower's line indexes are into this list.
  const lines = useMemo(() => data?.lines.filter((line) => line.text.trim()) ?? null, [data]);
  const follow = usePreviewFollow({ lines, synced: !!data?.synced, trackId, clock });
  const translations = new Map((data?.translationLines ?? []).map((line) => [line.t, line.text]));

  return (
    <Stack>
      <Stack gap="3xs">
        <Text fw={600}>{candidate.name}</Text>
        <Text size="sm" c="dimmed">
          {candidate.artists.join(", ")}
          {candidate.album ? ` · ${candidate.album}` : ""} · {formatDuration(candidate.duration_ms)} · {sourceLabel}
        </Text>
        {data && !data.synced ? (
          <Group>
            <Badge variant="outline" color="gray" size="sm">
              {t.app.noTimingTag}
            </Badge>
          </Group>
        ) : null}
        {follow.pausedAtMs !== null ? (
          <Text size="sm" c="dimmed">
            {fill(tp.pausedAt, { time: formatDuration(follow.pausedAtMs) })}
          </Text>
        ) : null}
      </Stack>
      <Divider />
      <Box ref={follow.areaRef}>
        <ScrollArea.Autosize mah="45vh" viewportRef={follow.viewportRef}>
          <Stack gap="xs">
            {error ? <Text c="red">{error}</Text> : null}
            {!data && !error ? <Text c="dimmed">{tp.loading}</Text> : null}
            {data && lines
              ? lines.map((line, i) => (
                  <PreviewLine
                    key={i}
                    index={i}
                    time={data.synced ? formatDuration(line.t) : undefined}
                    text={line.text}
                    translation={translations.get(line.t)}
                  />
                ))
              : null}
          </Stack>
        </ScrollArea.Autosize>
      </Box>
      <Divider />
      <Group>
        <Button onClick={onUse} disabled={!data}>
          {tp.use}
        </Button>
        <Button variant="subtle" color="gray" onClick={onBack}>
          {tp.back}
        </Button>
        {follow.positioned && !follow.following ? (
          <Button variant="light" ml="auto" onClick={follow.resume}>
            {tp.now}
          </Button>
        ) : null}
      </Group>
    </Stack>
  );
}
