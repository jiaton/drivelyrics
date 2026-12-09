import { Button, Center, Group, Stack, Text, ThemeIcon } from "@mantine/core";
import { IconUsers } from "@tabler/icons-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { RoomGuestHeader, RoomGuestLyrics } from "../../../components/ui/RoomGuestLayout";
import { useI18n } from "../../../i18n";
import { fill } from "../../../i18n/rich";
import { LyricsView } from "../../now-playing/components/LyricsView";
import { useWakeLock } from "../../now-playing/hooks/useWakeLock";
import { SYNC_LIMIT_MS } from "../../now-playing/lib/syncOffset";
import { GuestControls, type Display } from "./GuestControls";
import { GuestEnded } from "./GuestEntry";
import type { Grant } from "./roomApi";
import { roomPosition } from "./roomClock";
import { useRoomClock } from "./useRoomClock";
import { useRoomLyrics } from "./useRoomLyrics";
import { useRoomStream } from "./useRoomStream";
import { useRoomText } from "../i18n";

const displayKey = "roomGuest.display";

function loadDisplay(translation: boolean): Display {
  try {
    const raw = JSON.parse(sessionStorage.getItem(displayKey) ?? "{}") as Partial<Display>;
    return {
      translation: raw.translation === true || (raw.translation !== false && translation),
      jyutping: raw.jyutping === true,
      delta: typeof raw.delta === "number" && Math.abs(raw.delta) <= SYNC_LIMIT_MS ? raw.delta : 0,
    };
  } catch {
    return { translation, jyutping: false, delta: 0 };
  }
}

export function GuestLive({ grant: admittedGrant, resumed, onLeave }: { grant: Grant; resumed: boolean; onLeave: () => void }) {
  const { lang } = useI18n();
  const copy = useRoomText().guest;
  const [display, setDisplay] = useState(() => loadDisplay(lang === "zh"));
  const [ended, setEnded] = useState(false);
  const onEnded = useCallback(() => setEnded(true), []);
  const { status, snapshot, grant, generation } = useRoomStream(admittedGrant, resumed, ended);
  const revision = ended ? null : snapshot?.lyrics_revision ?? null;
  const lyrics = useRoomLyrics(revision, grant, generation, onEnded);
  const active = status !== "ended" && status !== "invalid" && !ended;
  const offset = useRoomClock(grant, generation, active);

  useEffect(() => {
    try {
      sessionStorage.setItem(displayKey, JSON.stringify(display));
    } catch {
      // The controls keep working for this page without storage.
    }
  }, [display]);

  const clockInput = useRef({ snapshot, delta: display.delta });
  clockInput.current = { snapshot, delta: display.delta };
  const readPosition = useCallback(() => roomPosition(
    clockInput.current.snapshot,
    offset.current === null ? null : offset.current + performance.now(),
    clockInput.current.delta,
  ), [offset]);

  useWakeLock(active && status === "live" && snapshot?.anchor?.playing === true);

  if (!active) return <GuestEnded onReset={onLeave} />;
  const { track, availability, mode } = snapshot ?? {};
  const notice = status === "full" ? copy.full : status === "throttled" ? copy.throttled
    : status === "reconnecting" ? copy.reconnecting : status === "connecting" ? copy.connecting
      : availability === "stale" ? copy.stale
        : availability === "waiting" ? (mode === "listen" ? copy.waitListen : mode === "search" ? copy.waitSync : copy.waitPlaying)
          : revision === null ? copy.noLyrics : !lyrics ? copy.loadingLyrics : !lyrics.synced ? copy.untimed : null;

  return (
    <Stack h="100%" gap={0}>
      <RoomGuestHeader>
        <Group gap="xs" wrap="nowrap" miw={0}>
          <ThemeIcon variant="light" color="green" radius="xl" size="lg"><IconUsers size={20} aria-hidden /></ThemeIcon>
          <Stack gap={0} miw={0}>
            <Text fw={600} size="sm" truncate>
              {snapshot ? `${fill(copy.listening, { host: snapshot.alias || copy.host })} · ${snapshot.viewer_count}` : copy.title}
            </Text>
            {track ? <Text size="sm" c="dimmed" truncate>{[track.title, track.artist].filter(Boolean).join(" — ")}</Text> : null}
          </Stack>
        </Group>
        <GuestControls baseline={snapshot?.host_offset_ms ?? 0} display={display}
          onChange={(patch) => setDisplay((current) => ({ ...current, ...patch }))}
          available={{ translation: !!lyrics?.translation_lines.length, jyutping: !!lyrics?.romanization_lines.length }} />
      </RoomGuestHeader>
      {lyrics?.lines.length ? (
        <RoomGuestLyrics>
          <LyricsView
            lines={lyrics.lines}
            translationLines={lyrics.translation_lines}
            showTranslation={display.translation}
            romanizationLines={lyrics.romanization_lines}
            showJyutping={display.jyutping}
            readPositionMs={lyrics.synced ? readPosition : undefined}
          />
        </RoomGuestLyrics>
      ) : (
        <Center flex={1} p="md">
          <Stack gap="md" align="center">
            <Text c="dimmed" ta="center" role="status">{notice ?? copy.noLyrics}</Text>
            {status === "full" || status === "throttled" ? <Button onClick={onLeave} variant="default">{copy.joinAnother}</Button> : null}
          </Stack>
        </Center>
      )}
      <Stack component="footer" align="center" gap="2xs" px="md" py="xs">
        {notice && lyrics?.lines.length ? <Text c="dimmed" size="sm" ta="center" role="status">{notice}</Text> : null}
        <Text c="dimmed" size="xs" ta="center">{copy.lyricsOnly}</Text>
      </Stack>
    </Stack>
  );
}
