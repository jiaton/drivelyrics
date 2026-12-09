import { Alert, Button, Divider, Group, Stack, Text, TextInput } from "@mantine/core";
import { IconLink, IconPointFilled, IconShare, IconUsers } from "@tabler/icons-react";
import { useEffect, useState, type FormEvent } from "react";
import { RoomInviteLink, RoomInvitePanel, RoomInviteQr, RoomModal } from "../../../components/ui/RoomInvitePanel";
import { useI18n } from "../../../i18n";
import { fill } from "../../../i18n/rich";
import { TIMEOUT_MS } from "../../../lib/retry";
import { CURRENT } from "./hostApi";
import { useRoomController, useRoomValue } from "./RoomHostProvider";
import { useRoomText } from "../i18n";

function useInviteQr(code: string | null) {
  const [qr, setQr] = useState<{ code: string; url: string }>();
  useEffect(() => {
    if (!code) return;
    const abort = new AbortController();
    let url: string | undefined;
    const timeout = setTimeout(() => abort.abort(), TIMEOUT_MS);
    fetch(`${CURRENT}/qr`, {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code }),
      signal: abort.signal,
    }).then((response) => {
      if (!response.ok) throw new Error("QR unavailable");
      return response.blob();
    }).then((blob) => {
      if (abort.signal.aborted) return;
      url = URL.createObjectURL(blob);
      setQr({ code, url });
    }).catch(() => undefined).finally(() => clearTimeout(timeout));
    return () => {
      clearTimeout(timeout);
      abort.abort();
      if (url) URL.revokeObjectURL(url);
    };
  }, [code]);
  return qr?.code === code ? qr.url : null;
}

export function RoomSheet() {
  const { lang } = useI18n();
  const copy = useRoomText().host;
  const controller = useRoomController()?.controller; // loaded before the sheet opens
  const state = useRoomValue((value) => value);
  const [alias, setAlias] = useState("");
  const [confirmation, setConfirmation] = useState<"end" | "rotate" | null>(null);
  const [feedback, setFeedback] = useState<{ code: string; text: string }>();
  const code = state?.code ?? null;
  const qr = useInviteQr(code);
  if (!controller || !state) return null;
  const { room, busy, problem } = state;
  const joinPage = new URL("/r", window.location.origin);
  const link = code ? new URL(`/r/${code}`, joinPage) : null;
  const displayUrl = (url: URL) => url.host + url.pathname;
  const error = problem ? <Text role="alert" c="red.4" size="sm">{copy.error}</Text> : null;
  const title = !room ? copy.startTitle : confirmation === "end" ? copy.endTitle : confirmation === "rotate" ? copy.rotateTitle : copy.title;
  const close = () => {
    if (busy) return;
    if (confirmation) setConfirmation(null);
    else controller.close();
  };

  const start = (event: FormEvent) => {
    event.preventDefault();
    void controller.start(alias);
  };

  const copyLink = async () => {
    if (!link || !code) return;
    try {
      await navigator.clipboard.writeText(link.href);
      setFeedback({ code, text: copy.copied });
    } catch {
      setFeedback({ code, text: copy.copyFailed });
    }
  };

  const share = async () => {
    if (!link || !code) return;
    try {
      await navigator.share({ title: copy.shareTitle, url: link.href });
    } catch (error) {
      if (!(error instanceof DOMException && error.name === "AbortError")) setFeedback({ code, text: copy.shareFailed });
    }
  };

  return (
    <RoomModal opened onClose={close} title={title} closeButtonProps={{ "aria-label": copy.close }}>
      {!room ? (
        <Stack component="form" onSubmit={start} gap="lg">
          <Text c="dimmed" size="sm">{copy.intro}</Text>
          <TextInput
            label={<>{copy.alias} <Text span size="xs" fw={400} c="dimmed">{copy.optional}</Text></>}
            description={copy.aliasHint}
            placeholder={copy.aliasPlaceholder}
            maxLength={48}
            autoComplete="off"
            value={alias}
            onChange={(event) => setAlias(event.currentTarget.value)}
          />
          <Alert icon={<IconUsers size={20} />} variant="light" color="green" radius="md">{copy.access}</Alert>
          {error}
          <Group justify="flex-end" gap="xs">
            <Button variant="subtle" color="gray" onClick={close}>{copy.cancel}</Button>
            <Button type="submit" loading={busy} disabled={!controller.hasSource()}>{copy.start}</Button>
          </Group>
        </Stack>
      ) : confirmation ? (
        <Stack>
          <Text c="dimmed" size="sm">{confirmation === "end" ? copy.endConfirm : copy.rotateConfirm}</Text>
          {error}
          <Group justify="flex-end" gap="xs">
            <Button variant="subtle" color="gray" onClick={close}>{copy.cancel}</Button>
            <Button color={confirmation === "end" ? "red" : "green"} loading={busy} disabled={!room.lease}
              onClick={async () => {
                const done = confirmation === "end" ? await controller.end() : await controller.rotate();
                if (done) setConfirmation(null);
              }}>
              {confirmation === "end" ? copy.end : copy.rotate}
            </Button>
          </Group>
        </Stack>
      ) : (
        <Stack gap="sm">
          <Group gap="2xs">
            <IconPointFilled size={14} color="var(--mantine-color-green-5)" aria-hidden />
            <Text c="dimmed" size="sm">
              {fill(copy.watching, { count: String(room.viewer_count) })} · {copy.visibleAs}{" "}
              <Text span c="bright" fw={600}>{room.alias ?? copy.genericHost}</Text>
            </Text>
          </Group>
          {!room.lease ? (
            <Alert variant="light" color="gray" radius="md">
              {room.can_resume ? copy.resumeHint : copy.controlledElsewhere}
              {room.can_resume ? (
                <Group mt="xs"><Button size="sm" loading={busy} onClick={() => void controller.resume()}>{copy.resume}</Button></Group>
              ) : null}
            </Alert>
          ) : null}
          {code && link ? (
            <>
              <RoomInvitePanel label={copy.code} code={`${code.slice(0, 3)} ${code.slice(3)}`}>
                <Text c="dimmed" size="sm">{fill(copy.sayCode, { url: displayUrl(joinPage) })}</Text>
              </RoomInvitePanel>
              <Group gap="xs">
                <Button variant="default" leftSection={<IconLink size={16} />} onClick={() => void copyLink()}>{copy.copy}</Button>
                {typeof navigator.share === "function" ? (
                  <Button variant="subtle" color="gray" leftSection={<IconShare size={16} />} onClick={() => void share()}>{copy.share}</Button>
                ) : null}
                <Text role="status" size="xs" c="dimmed">{feedback?.code === code ? feedback.text : ""}</Text>
              </Group>
              <Group justify="space-between" wrap="nowrap" gap="xs">
                <Stack gap="3xs" miw={0}>
                  <Text size="xs" c="dimmed">{copy.direct}</Text>
                  <RoomInviteLink>{displayUrl(link)}</RoomInviteLink>
                  <Text size="xs" c="dimmed">
                    {fill(copy.expires, { date: new Date(room.expires_at_ms).toLocaleDateString(lang === "zh" ? "zh-CN" : "en", {
                      month: "short", day: "numeric", year: "numeric",
                    }) })}
                  </Text>
                </Stack>
                {qr ? <RoomInviteQr url={qr} label={copy.qr} /> : null}
              </Group>
            </>
          ) : (
            <Text size="sm" c="dimmed">{copy.missingCode}</Text>
          )}
          {error}
          <Divider />
          <Group justify="space-between" gap="xs">
            {room.lease ? (
              <Group gap="xs">
                <Button variant="light" color="red" size="sm" onClick={() => setConfirmation("end")}>{copy.end}</Button>
                <Button variant="subtle" color="gray" size="sm" onClick={() => setConfirmation("rotate")}>{copy.rotate}</Button>
              </Group>
            ) : null}
            <Button variant="white" color="dark" ml="auto" onClick={close}>{copy.done}</Button>
          </Group>
        </Stack>
      )}
    </RoomModal>
  );
}
