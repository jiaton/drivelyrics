import { useEffect, useRef, useState, type FormEvent } from "react";
import { Button, Flex, Group, ScrollArea, Stack, Text, TextInput } from "@mantine/core";
import { IconChevronLeft, IconLock, IconMicrophone, IconSearch } from "@tabler/icons-react";
import { LoadingSpinner } from "../../../components/ui/LoadingSpinner";
import { LyricsArea } from "../../../components/ui/LyricsArea";
import { ToggleChip } from "../../../components/ui/ToggleChip";
import { ApiError } from "../../../lib/api";
import { navigate, useLocation } from "../../../lib/nav";
import { useI18n } from "../../../i18n";
import type { LyricsData } from "../../now-playing/api/useLyrics";
import { LyricsView } from "../../now-playing/components/LyricsView";
import { useWakeLock } from "../../now-playing/hooks/useWakeLock";
import { usePreferences } from "../../preferences/api/usePreferences";
import { fetchSong, searchSongs } from "../api/search";
import type { SearchHit } from "../types";
import { SearchResult } from "./SearchResult";
import type { ClientNowPlaying, LyricLine } from "../../now-playing/types";
import { RoomHostButton } from "../../rooms/host/RoomHostButton";
import { useRoomController, useRoomExists, useRoomHosting, useRoomPresentation } from "../../rooms/host/RoomHostProvider";
import { lyricsIdentity, WAITING, type LocalPresentation } from "../../rooms/host/hostApi";
import { RESUME_GRACE_MS, clearAnchor, clockAt, loadAnchor, resumePosition, saveAnchor } from "../lib/playAlong";
import { useRoomText } from "../../rooms/i18n";

const hitKey = (h: SearchHit) => `${h.source}:${h.song_id}`;
const searchUrl = (params: Record<string, string>) => `/search?${new URLSearchParams(params)}`;

/**
 * Look up any song's lyrics, playing or not. State lives in the URL (/search?q=…&song=
 * source:id), so the browser's back button steps through it. The now-playing screen is
 * unmounted while this is open, which closes its stream — the server stops polling
 * Spotify a minute later and starts again the moment "Exit search" goes back.
 */
export function SearchScreen() {
  const { t } = useI18n();
  const roomText = useRoomText();
  const ts = t.app.search;
  const location = useLocation();
  const params = new URLSearchParams(location.split("?")[1] ?? "");
  const query = params.get("q") ?? "";
  const song = params.get("song") ?? "";

  const [input, setInput] = useState(query);
  const [results, setResults] = useState<SearchHit[] | null>(null);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [loadedSong, setLoadedSong] = useState<{ id: string; data: LyricsData } | null>(null);
  const lyrics = loadedSong?.id === song ? loadedSong.data : null;
  const [songError, setSongError] = useState<string | null>(null);
  // The one result whose first lines show under it (hitKey), if any.
  const [previewed, setPreviewed] = useState<string | null>(null);
  const { preferences, updatePreferences } = usePreferences();
  // Play-along: null = static (read freely); else the clock the lyrics follow.
  const clockRef = useRef<ClientNowPlaying | null>(null);
  const clockSong = useRef<string | null>(null);
  const [following, setFollowing] = useState(false);
  const controller = useRoomController();
  const roomExists = useRoomExists();
  const hosting = useRoomHosting();
  const hit = results?.find((h) => hitKey(h) === song);
  const identity = lyrics && lyricsIdentity(lyrics.source, lyrics.songId);
  const lastLine = lyrics?.lines[lyrics.lines.length - 1]?.t;
  const presentationFor = (clock: ClientNowPlaying | null): LocalPresentation | undefined =>
    clock && identity && hit && lastLine !== undefined ? {
      mode: "search",
      track: { id: song, title: hit.name, artist: hit.artists.join(", "), duration_ms: hit.duration_ms },
      clock,
      endMs: lastLine + RESUME_GRACE_MS,
      lyrics: identity,
    } : undefined;

  const presentation = following && clockSong.current === song ? presentationFor(clockRef.current) : undefined;
  // A fresh page load may find a server anchor before the local lyrics/anchor are
  // restored. Let it run until this screen explicitly locks or stops following.
  useRoomPresentation(presentation, { preserveWhenMissing: true });


  const anchor = (line: LyricLine) => {
    clockRef.current = clockAt(line.t, performance.now());
    clockSong.current = song;
    saveAnchor({ song, positionMs: line.t, at: Date.now() });
    const presentation = presentationFor(clockRef.current);
    if (presentation) controller?.setPresentation(presentation);
    setFollowing(true);
  };
  const stopFollowing = () => {
    clockRef.current = null;
    clearAnchor();
    controller?.setPresentation(WAITING);
    setFollowing(false);
  };

  // A song opened (or reopened) whose anchor is still running: carry on from where it is now.
  useEffect(() => {
    clockRef.current = null;
    setFollowing(false);
    if (!lyrics || lyrics.lines.length === 0 || !lyrics.synced) return;
    const position = resumePosition(loadAnchor(), song, lyrics.lines[lyrics.lines.length - 1].t, Date.now());
    if (position !== null) {
      clockRef.current = clockAt(position, performance.now());
      clockSong.current = song;
      setFollowing(true);
    }
  }, [lyrics, song]);

  useWakeLock(preferences.keep_screen_awake && !!lyrics);

  useEffect(() => setInput(query), [query]); // back/forward puts the field in step

  useEffect(() => {
    setResults(null);
    setSearchError(null);
    setPreviewed(null);
    if (!query) return;
    let cancelled = false;
    searchSongs(query)
      .then((hits) => !cancelled && setResults(hits))
      .catch((err: Error) => !cancelled && setSearchError(err instanceof ApiError && err.status === 429 ? ts.tooFast : ts.failed));
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query]);

  useEffect(() => {
    setSongError(null);
    const [source, songId] = song.split(":");
    if (!source || !songId) return;
    let cancelled = false;
    fetchSong(source, songId)
      .then((data) => !cancelled && setLoadedSong({ id: song, data }))
      .catch((err: Error) => !cancelled && setSongError(err instanceof ApiError && err.status === 422 ? ts.noSynced : ts.failed));
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [song]);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const q = input.trim();
    if (q) navigate(searchUrl({ q }));
  };
  const exit = () => navigate("/");
  const label = (source: string) => t.app.sourceNames[source] ?? source;

  if (song) {
    // Synced lyrics can follow, which adds "Share lyrics" (the room button): take the two-row phone layout
    // from the start, so a tap that starts play-along doesn't move the lyrics.
    const crowded = following || roomExists || !!lyrics?.synced;
    // The follow state has one slot under the header, always a chip's height: the hint
    // (or "No timing") while static, "Stop following" (and the room's line while
    // hosting) once following — so starting or stopping play-along never moves the lyrics.
    const status = !lyrics ? null : !lyrics.synced ? t.app.noTiming : !following ? ts.followHint : hosting ? roomText.host.following : null;
    return (
      <Stack h="100%" gap={0}>
        {/* Hosting (or being able to) adds actions: on a phone the song keeps the first
            row to itself and the actions get the second (from the start for synced lyrics). */}
        <Flex px="md" py="sm" gap="sm" direction={crowded ? { base: "column", sm: "row" } : "row"}
          align={crowded ? { base: "stretch", sm: "center" } : "center"}>
          <Group gap="sm" wrap="nowrap" flex={1} miw={0}>
            <Button variant="subtle" color="gray" px="xs" leftSection={<IconChevronLeft size={18} />} onClick={() => navigate(searchUrl({ q: query }))}>
              {ts.results}
            </Button>
            <Text c="dimmed" size="sm" truncate flex={1}>
              {hit ? `${hit.name} — ${hit.artists.join(", ")} · ${label(hit.source)}` : ""}
            </Text>
          </Group>
          <Group gap={crowded ? "xs" : "sm"} wrap={crowded ? "wrap" : "nowrap"}>
            {lyrics && lyrics.translationLines.length > 0 ? (
              <ToggleChip pressed={preferences.show_translation} onClick={() => updatePreferences({ show_translation: !preferences.show_translation })}>
                {ts.translation}
              </ToggleChip>
            ) : null}
            {lyrics?.cantonese ? (
              <ToggleChip pressed={preferences.show_jyutping} onClick={() => updatePreferences({ show_jyutping: !preferences.show_jyutping })}>
                {ts.jyutping}
              </ToggleChip>
            ) : null}
            <RoomHostButton canStart={presentation !== undefined} />
            <ExitButton label={ts.exit} onClick={exit} />
          </Group>
        </Flex>
        <Group justify="center" gap="xs" wrap="nowrap" mih="chip" px="md" mb="xs">
          {hosting && following ? <IconLock size={14} color="var(--mantine-color-green-5)" aria-hidden /> : null}
          {status ? (
            <Text size="xs" c="dimmed" truncate miw={0}>
              {status}
            </Text>
          ) : null}
          {following ? (
            <ToggleChip pressed onClick={stopFollowing}>
              {ts.stopFollow}
            </ToggleChip>
          ) : null}
        </Group>
        <LyricsArea>
          {songError ? (
            <Text c="red" px="xl" py="md">
              {songError}
            </Text>
          ) : !lyrics ? (
            <LoadingSpinner />
          ) : (
            <LyricsView
              lines={lyrics.lines}
              translationLines={lyrics.translationLines}
              showTranslation={preferences.show_translation}
              romanizationLines={lyrics.romanizationLines}
              showJyutping={preferences.show_jyutping}
              nowPlayingRef={following ? clockRef : undefined}
              syncOffsetMs={hosting ? preferences.sync_offset_ms : undefined}
              onLineTap={lyrics.synced ? anchor : undefined}
            />
          )}
        </LyricsArea>
      </Stack>
    );
  }

  return (
    <Stack h="100%" gap={0}>
      <Flex direction={{ base: "column", sm: "row" }} align={{ base: "stretch", sm: "center" }} px="md" py="sm" gap="sm">
        <Group component="form" onSubmit={submit} role="search" gap="sm" wrap="nowrap" flex={1}>
          <TextInput
            flex={1}
            type="search"
            enterKeyHint="search"
            value={input}
            onChange={(e) => setInput(e.currentTarget.value)}
            placeholder={ts.placeholder}
            aria-label={ts.placeholder}
            maxLength={100}
            autoFocus={!query}
            leftSection={<IconSearch size={18} />}
          />
          <Button type="submit" disabled={!input.trim()}>
            {ts.submit}
          </Button>
        </Group>
        <Group justify="space-between" gap="sm" wrap="nowrap">
          <Button variant="subtle" color="gray" px="xs" leftSection={<IconMicrophone size={18} />} onClick={() => navigate("/listen")}>
            {t.app.openListen}
          </Button>
          <RoomHostButton />
          <ExitButton label={ts.exit} onClick={exit} />
        </Group>
      </Flex>
      <ScrollArea flex={1} px="md">
        <Stack gap="3xs" pb="lg">
          {!query ? <Text c="dimmed" py="md">{ts.hint}</Text> : null}
          {query && !results && !searchError ? <Text c="dimmed" py="md">{ts.searching}</Text> : null}
          {searchError ? <Text c="red" py="md">{searchError}</Text> : null}
          {results?.length === 0 ? <Text c="dimmed" py="md">{ts.nothingFound}</Text> : null}
          {results?.map((h) => (
            <SearchResult
              key={hitKey(h)}
              hit={h}
              source={label(h.source)}
              expanded={previewed === hitKey(h)}
              onToggle={() => setPreviewed((open) => (open === hitKey(h) ? null : hitKey(h)))}
              onOpen={() => navigate(searchUrl({ q: query, song: hitKey(h) }))}
            />
          ))}
        </Stack>
      </ScrollArea>
    </Stack>
  );
}

/** Back to the lyrics screen. */
function ExitButton({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <Button variant="subtle" color="gray" px="xs" onClick={onClick}>
      {label}
    </Button>
  );
}
