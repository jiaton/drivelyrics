import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Button, Group, Stack, Text } from "@mantine/core";
import { IconChevronDown, IconChevronLeft, IconKey } from "@tabler/icons-react";
import { LoadingSpinner } from "../../../components/ui/LoadingSpinner";
import { LyricsArea } from "../../../components/ui/LyricsArea";
import { RoundButton } from "../../../components/ui/RoundButton";
import { ToggleChip } from "../../../components/ui/ToggleChip";
import { ApiError } from "../../../lib/api";
import { navigate } from "../../../lib/nav";
import { fill } from "../../../i18n/rich";
import { useI18n } from "../../../i18n";
import { useLyrics } from "../../now-playing/api/useLyrics";
import { LyricsView } from "../../now-playing/components/LyricsView";
import { useWakeLock } from "../../now-playing/hooks/useWakeLock";
import type { ClientNowPlaying, LyricLine, TrackRef } from "../../now-playing/types";
import { usePreferences } from "../../preferences/api/usePreferences";
import { candidatesOf, firstWithLyrics, listenApi, trackOf, type KeyStatus, type Recognized } from "../api/listenApi";
import { useRoomController, useRoomHosting, useRoomPresentation } from "../../rooms/host/RoomHostProvider";
import { RoomHostButton } from "../../rooms/host/RoomHostButton";
import { lyricsIdentity, type LocalPresentation } from "../../rooms/host/hostApi";
import { OUTRO_GUESS_MS, clockFrom, nextListenAt, positionAt, setPosition } from "../lib/clock";
import { MicRecorder } from "../lib/recorder";
import { ListenKeySetup } from "./ListenKeySetup";

const FIRST_CLIP_MS = 6000; // short is enough: 6 s clips matched 100% in tests (2026-10-17)
const LONGER_CLIP_MS = 10000; // once more, longer, before giving up
const NUDGE_MS = 500;
const UNKNOWN_END_MS = 120_000;

type View = "loading" | "setup" | "start" | "following" | "unsupported" | "denied";
type Activity = null | "listening" | "longer" | "recognizing";

/**
 * /listen: recognise the song playing in the room from the microphone and follow its
 * lyrics on this device's clock — karaoke without searching. Phones and tablets (a
 * car's browser has no microphone). The position comes from AudD (±0.5 s); tapping
 * the line being sung, or ±0.5 s, corrects it; the next song is recognised when this
 * one should end.
 */
export function ListenScreen() {
  const { t } = useI18n();
  const tl = t.app.listen;
  const [view, setView] = useState<View>("loading");
  const [key, setKey] = useState<KeyStatus | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [activity, setActivity] = useState<Activity>(null);
  const [note, setNote] = useState<string | null>(null);
  const [match, setMatch] = useState<Recognized | null>(null);
  const [chosen, setChosen] = useState(0); // which candidate's lyrics are shown
  const [picking, setPicking] = useState(false);
  // The last unrecognised recording, playable on this device only (never uploaded again):
  // lets the user hear whether the microphone caught the music at all.
  const [lastClip, setLastClip] = useState<string | null>(null);
  const clockRef = useRef<ClientNowPlaying | null>(null);
  const recorder = useRef(new MicRecorder());
  const nextTimer = useRef<number | undefined>(undefined);
  const busy = useRef(false);
  const { preferences, saved, updatePreferences } = usePreferences();
  const controller = useRoomController();
  const hosting = useRoomHosting();

  useWakeLock(view === "following" && preferences.keep_screen_awake);

  useEffect(() => {
    listenApi
      .keyStatus()
      .then((status) => {
        setKey(status);
        setView(!MicRecorder.supported() ? "unsupported" : status.configured ? "start" : "setup");
      })
      .catch((err: Error) => setProblem(err.message));
    const mic = recorder.current;
    return () => {
      window.clearTimeout(nextTimer.current);
      mic.close();
    };
  }, []);

  const lastLineRef = useRef<number | null>(null); // for songs recognised without a duration
  const scheduleNext = useCallback(() => {
    window.clearTimeout(nextTimer.current);
    const at = clockRef.current ? nextListenAt(clockRef.current, lastLineRef.current) : null;
    if (at !== null) nextTimer.current = window.setTimeout(() => listenRef.current(true), Math.max(1000, at - performance.now()));
  }, []);

  const listen = useCallback(
    async (automatic = false) => {
      if (busy.current) return;
      busy.current = true;
      setNote(null);
      try {
        await recorder.current.open();
      } catch {
        busy.current = false;
        setView("denied");
        return;
      }
      try {
        for (const clipMs of [FIRST_CLIP_MS, LONGER_CLIP_MS]) {
          setActivity(clipMs === FIRST_CLIP_MS ? "listening" : "longer");
          const { blob, startedAt, filename } = await recorder.current.record(clipMs);
          setActivity("recognizing");
          const result = await listenApi.recognize(blob, filename, clipMs);
          if (!result.matched) {
            setLastClip((old) => {
              if (old) URL.revokeObjectURL(old);
              return URL.createObjectURL(blob);
            });
          }
          if (result.matched) {
            const choice = await firstWithLyrics(candidatesOf(result), result.duration_ms);
            clockRef.current = clockFrom(result, startedAt);
            setChosen(choice);
            setMatch(result);
            setPicking(false);
            setView("following");
            scheduleNext();
            return;
          }
        }
        setNote(automatic ? tl.noNext : tl.noMatch);
      } catch (err) {
        if (err instanceof ApiError && (err.status === 402 || err.status === 409)) {
          setProblem(err.status === 402 ? fill(tl.keyRejected, { detail: err.message.replace(/^AudD refused the key: /, "") }) : null);
          setView("setup");
        } else {
          setNote(err instanceof Error ? err.message : String(err));
        }
      } finally {
        recorder.current.close(); // not listening any more: the mic indicator goes off
        busy.current = false;
        setActivity(null);
      }
    },
    [scheduleNext, tl],
  );
  const listenRef = useRef(listen);
  listenRef.current = listen;

  const moveTo = (positionMs: number) => {
    if (!clockRef.current) return;
    clockRef.current = setPosition(clockRef.current, positionMs, performance.now());
    const presentation = presentationFor(clockRef.current);
    if (presentation) controller?.setPresentation(presentation);
    scheduleNext();
  };
  const nudge = (deltaMs: number) => clockRef.current && moveTo(positionAt(clockRef.current, performance.now()) + deltaMs);
  const lockLine = (line: LyricLine) => moveTo(line.t);

  const candidates = useMemo(() => (match ? candidatesOf(match) : []), [match]);
  const current = candidates[chosen] ?? candidates[0];
  const track = useMemo<TrackRef | null>(() => (current ? trackOf(current, match?.duration_ms) : null), [current, match]);
  const sourceKey = !saved ? "" : saved.lyrics_source === "auto" ? `auto:${saved.show_translation}` : saved.lyrics_source;
  const lyrics = useLyrics(saved ? track : null, sourceKey);
  // Untimed lyrics (someone picked them by hand) have no last-line time to go on.
  const lastLine = lyrics.resolved && lyrics.synced ? lyrics.lines[lyrics.lines.length - 1]?.t ?? null : null;
  const presentationFor = (clock: ClientNowPlaying | null): LocalPresentation | undefined => {
    if (view !== "following" || !clock || !track || !lyrics.resolved) return undefined;
    return {
      mode: "listen",
      track: { id: track.trackId, title: track.title, artist: track.artist, duration_ms: track.durationMs },
      lyrics: lyricsIdentity(lyrics.source, lyrics.songId),
      clock,
      endMs: track.durationMs ?? (lastLine === null ? (clock.progress_ms ?? 0) + UNKNOWN_END_MS : lastLine + OUTRO_GUESS_MS),
    };
  };
  const presentation = presentationFor(clockRef.current);
  useRoomPresentation(presentation, { preserveWhenMissing: true });
  useEffect(() => {
    lastLineRef.current = lastLine;
    if (!match?.duration_ms && lastLine !== null) scheduleNext(); // the lyrics give a guess
  }, [lastLine, match, scheduleNext]);

  const status = activity === "listening" ? tl.listening : activity === "longer" ? tl.longer : activity === "recognizing" ? tl.recognizing : note;
  const exit = (
    <Button variant="subtle" color="gray" px="xs" leftSection={<IconChevronLeft size={18} />} onClick={() => navigate("/")}>
      {tl.exit}
    </Button>
  );

  if (problem && !key) {
    return (
      <Text c="red" p="xl">
        {problem}
      </Text>
    );
  }
  if (view === "loading") return <LoadingSpinner />;

  if (view === "setup" && key) {
    return (
      <Stack gap={0}>
        {/* Wraps rather than squeezing the buttons: with "Sharing · 3" a 320 px phone has no room for all. */}
        <Group px="md" py="sm" gap="sm">
          {exit}
          <Text c="dimmed" size="sm" truncate flex={1}>
            {tl.title}
          </Text>
          <RoomHostButton />
        </Group>
        <ListenKeySetup
          status={key}
          problem={problem}
          onSaved={(next) => {
            setKey(next);
            setProblem(null);
            if (next.configured) setView("start");
          }}
        />
      </Stack>
    );
  }

  if (view !== "following") {
    const message = view === "unsupported" ? tl.unsupported : view === "denied" ? tl.denied : null;
    return (
      <Stack h="100%" gap={0}>
        {/* Wraps rather than squeezing the buttons: with "Sharing · 3" a 320 px phone has no room for all. */}
        <Group px="md" py="sm" gap="sm">
          {exit}
          <Text c="dimmed" size="sm" truncate flex={1}>
            {tl.title}
          </Text>
          <RoomHostButton />
          {key?.configured ? (
            <Button variant="subtle" color="gray" px="xs" leftSection={<IconKey size={18} />} onClick={() => setView("setup")}>
              {tl.keyChange}
            </Button>
          ) : null}
        </Group>
        <Stack flex={1} align="center" justify="center" gap="lg" p="lg" ta="center">
          {message ? (
            <Text maw="measureSm">{message}</Text>
          ) : (
            <>
              <RoundButton busy={activity !== null} label={tl.start} onClick={() => listen()}>
                {activity ? status : tl.start}
              </RoundButton>
              <Text maw="measureSm" c="dimmed">
                {note ?? tl.hint}
              </Text>
              {note && lastClip ? (
                <Stack gap="2xs" align="center">
                  <Text size="sm" c="dimmed">
                    {tl.lastClip}
                  </Text>
                  <audio controls src={lastClip} />
                </Stack>
              ) : null}
              <Text maw="measureSm" size="xs" c="dimmed">
                {tl.privacy}
              </Text>
            </>
          )}
        </Stack>
      </Stack>
    );
  }

  return (
    <Stack h="100%" gap={0}>
      <Group px="md" py="sm" gap="xs">
        {exit}
        <Button variant="subtle" color="gray" px="xs" rightSection={<IconChevronDown size={16} />} onClick={() => setPicking((v) => !v)}>
          {current?.title} — {current?.artist}
          {match && !match.exact ? ` · ${tl.estimated}` : ""}
          {status ? ` · ${status}` : ""}
        </Button>
        <Group gap="xs" ml="auto">
          <RoomHostButton canStart={presentation !== undefined} />
          {lyrics.translationLines.length > 0 ? (
            <ToggleChip pressed={preferences.show_translation} onClick={() => updatePreferences({ show_translation: !preferences.show_translation })}>
              {t.app.search.translation}
            </ToggleChip>
          ) : null}
          {lyrics.cantonese ? (
            <ToggleChip pressed={preferences.show_jyutping} onClick={() => updatePreferences({ show_jyutping: !preferences.show_jyutping })}>
              {t.app.search.jyutping}
            </ToggleChip>
          ) : null}
          <Button size="xs" variant="default" onClick={() => nudge(-NUDGE_MS)} aria-label="-0.5 s">
            −0.5s
          </Button>
          <Button size="xs" variant="default" onClick={() => nudge(NUDGE_MS)} aria-label="+0.5 s">
            +0.5s
          </Button>
          <Button size="xs" variant="default" onClick={() => listen()} disabled={activity !== null}>
            {tl.resync}
          </Button>
        </Group>
      </Group>
      {picking || (!lyrics.loading && lyrics.lines.length === 0 && current) ? (
        <Stack gap="xs" px="lg" pb="sm">
          <Text c="dimmed">
            {lyrics.lines.length === 0 && current ? `${fill(tl.recognizedAs, { title: current.title, artist: current.artist })}. ` : ""}
            {tl.notThisSong}
          </Text>
          <Group gap="xs">
            {candidates.map((c, i) => (
              <ToggleChip
                key={c.track_id}
                pressed={i === chosen}
                onClick={() => {
                  setChosen(i);
                  setPicking(false);
                }}
              >
                {c.title} — {c.artist}
              </ToggleChip>
            ))}
            <ToggleChip pressed={false} onClick={() => navigate(`/search?${new URLSearchParams({ q: current?.title ?? "" })}`)}>
              {tl.searchLyrics}
            </ToggleChip>
          </Group>
        </Stack>
      ) : null}
      <LyricsArea>
        {lyrics.loading && lyrics.lines.length === 0 ? (
          <LoadingSpinner />
        ) : lyrics.lines.length === 0 ? (
          <Text c="dimmed" px="xl" py="md">
            {tl.noLyrics}
          </Text>
        ) : (
          <LyricsView
            lines={lyrics.lines}
            translationLines={lyrics.translationLines}
            showTranslation={preferences.show_translation}
            romanizationLines={lyrics.romanizationLines}
            showJyutping={preferences.show_jyutping}
            nowPlayingRef={lyrics.synced ? clockRef : undefined}
            syncOffsetMs={hosting ? preferences.sync_offset_ms : undefined}
            onLineTap={lyrics.synced ? lockLine : undefined}
          />
        )}
      </LyricsArea>
      <Text size="xs" c="dimmed" ta="center" px="lg" py="xs">
        {lyrics.synced ? tl.tapHint : t.app.noTiming}
      </Text>
    </Stack>
  );
}
