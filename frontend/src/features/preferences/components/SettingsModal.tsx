import { Anchor, Button, Divider, Group, Modal, SegmentedControl, Slider, Stack, Switch, Text } from "@mantine/core";
import { IconBrandSpotify, IconChartBar, IconDevices, IconLogout, IconRss, IconUsers } from "@tabler/icons-react";
import { api } from "../../../lib/api";
import { clearCache } from "../../../lib/cache";
import { signOut } from "../../auth/api/useMe";
import { useI18n } from "../../../i18n";
import { useRoomExists } from "../../rooms/host/RoomHostProvider";
import { RoomHostButton } from "../../rooms/host/RoomHostButton";
import { LanguageChoice } from "../../../components/shared/LanguageChoice";
import { OptionRow } from "../../../components/shared/OptionRow";
import type { User } from "../../auth/types";
import type { Sources, SourceName } from "../../now-playing/api/useSources";
import { navigate } from "../../../lib/nav";
import { fill } from "../../../i18n/rich";
import type { LyricsSource, Preferences, PreferencesPatch } from "../types";
import { useRoomText } from "../../rooms/i18n";

const LYRICS_SOURCES: LyricsSource[] = ["auto", "netease", "lrclib"];
const NOW_PLAYING_SOURCES: SourceName[] = ["spotify", "feed"];

export function SettingsModal({
  user,
  lyricsSources,
  preferences,
  cantonese,
  sources,
  onSelectSource,
  onChange,
  onClose,
}: {
  user: User;
  lyricsSources: string[];
  preferences: Preferences;
  /** Whether the current track is Cantonese as this reader sees it, and their vote; null when no lyrics are shown. */
  cantonese: { value: boolean; onChange: (next: boolean) => void } | null;
  sources: Sources;
  onSelectSource: (source: SourceName) => void;
  onChange: (patch: PreferencesPatch) => void;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const ts = t.app.settings;
  const roomExists = useRoomExists();
  const roomText = useRoomText();
  const offset = preferences.sync_offset_ms;
  const offsetText = (ms: number) => (ms === 0 ? ts.syncOn : fill(ms > 0 ? ts.syncEarlier : ts.syncLater, { s: String(Math.abs(ms) / 1000) }));
  const ready = (source: SourceName) => (source === "spotify" ? sources.spotify_connected : sources.feed_enabled);

  // A source that isn't set up yet isn't chosen here: the tap opens its setup instead.
  const chooseNowPlaying = (value: string) => {
    const source = NOW_PLAYING_SOURCES.find((s) => s === value);
    if (!source) return;
    if (ready(source)) onSelectSource(source);
    else if (source === "feed") navigate("/feed");
    else navigate("/spotify/setup");
  };

  return (
    <Modal opened onClose={onClose} title={ts.title} size="md" closeButtonProps={{ "aria-label": t.app.closeSettings }}>
      <Stack>
        <OptionRow label={ts.nowPlayingFrom}>
          <SegmentedControl
            aria-label={ts.nowPlayingFrom}
            value={sources.effective ?? ""}
            onChange={chooseNowPlaying}
            data={NOW_PLAYING_SOURCES.map((value) => ({
              value,
              label: ready(value) ? ts.sourceNames[value] : `${ts.sourceNames[value]} (${ts.notSetUp})`,
            }))}
          />
        </OptionRow>
        {roomExists || sources.effective ? (
          <Group><RoomHostButton canStart={sources.effective !== null} onOpen={onClose} /></Group>
        ) : null}

        <Stack gap="2xs">
          <Group justify="space-between">
            <Text>{ts.syncOffset}</Text>
            <Text size="sm" c="dimmed">
              {offsetText(offset)}
            </Text>
          </Group>
          <Slider
            aria-label={ts.syncOffset}
            min={-3000}
            max={3000}
            step={250}
            value={offset}
            onChange={(value) => onChange({ sync_offset_ms: value })}
            label={offsetText}
            marks={[{ value: -3000, label: "−3" }, { value: 0, label: "0" }, { value: 3000, label: "+3" }]}
            mb="md"
          />
        </Stack>

        <Switch label={ts.showTranslation} checked={preferences.show_translation} onChange={(e) => onChange({ show_translation: e.currentTarget.checked })} />
        <Switch label={ts.showJyutping} checked={preferences.show_jyutping} onChange={(e) => onChange({ show_jyutping: e.currentTarget.checked })} />
        {preferences.show_jyutping && cantonese ? (
          <Switch
            ml="lg"
            label={ts.thisSongCantonese}
            description={ts.cantoneseHint}
            checked={cantonese.value}
            onChange={(e) => cantonese.onChange(e.currentTarget.checked)}
          />
        ) : null}
        <Switch label={ts.showAlbumArt} checked={preferences.show_album_art} onChange={(e) => onChange({ show_album_art: e.currentTarget.checked })} />
        <Switch label={ts.keepAwake} checked={preferences.keep_screen_awake} onChange={(e) => onChange({ keep_screen_awake: e.currentTarget.checked })} />

        {/* Only a choice when this deployment has more than one source (NetEase is optional). */}
        {lyricsSources.length > 1 ? (
          <Stack gap="2xs">
            <OptionRow label={ts.lyricsSource}>
              <SegmentedControl
                aria-label={ts.lyricsSource}
                value={preferences.lyrics_source}
                onChange={(value) => {
                  const source = LYRICS_SOURCES.find((s) => s === value);
                  if (source) onChange({ lyrics_source: source });
                }}
                data={LYRICS_SOURCES.map((value) => ({ value, label: value === "auto" ? ts.sourceAuto : (t.app.sourceNames[value] ?? value) }))}
              />
            </OptionRow>
            <Text size="sm" c="dimmed">
              {ts.sourceHints[preferences.lyrics_source]}
              {ts.fixWins}
            </Text>
          </Stack>
        ) : null}

        <OptionRow label={t.language}>
          <LanguageChoice />
        </OptionRow>

        <Divider />

        <Text c="dimmed" truncate>
          {ts.signedInAs}{" "}
          <Text span c="bright">
            {user.email}
          </Text>
        </Text>
        <Group gap="sm">
          <Button variant="default" leftSection={<IconUsers size={18} />} onClick={() => navigate("/r")}>
            {roomText.guest.title}
          </Button>
          <Button variant="default" leftSection={<IconBrandSpotify size={18} />} onClick={() => navigate("/spotify/setup")}>
            {ts.spotifyApp}
          </Button>
          <Button variant="default" leftSection={<IconRss size={18} />} onClick={() => navigate("/feed")}>
            {ts.feedSettings}
          </Button>
          <Button variant="default" leftSection={<IconDevices size={18} />} onClick={() => navigate("/devices")}>
            {ts.devices}
          </Button>
          {user.role === "admin" ? (
            <Button variant="default" leftSection={<IconChartBar size={18} />} onClick={() => window.location.assign("/admin")}>
              {ts.stats}
            </Button>
          ) : null}
          <Button
            variant="subtle"
            color="gray"
            leftSection={<IconLogout size={18} />}
            onClick={() => {
              if (window.confirm(ts.signOutConfirm)) signOut();
            }}
          >
            {ts.signOut}
          </Button>
        </Group>
        <Group>
          <Anchor
            component="button"
            c="red"
            size="sm"
            onClick={() => {
              if (window.confirm(ts.deleteConfirm)) {
                api("/api/account", { method: "DELETE" }).then(() => {
                  clearCache();
                  window.location.assign("/");
                });
              }
            }}
          >
            {ts.deleteAccount}
          </Anchor>
        </Group>
      </Stack>
    </Modal>
  );
}
