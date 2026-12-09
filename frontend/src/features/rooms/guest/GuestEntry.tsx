import { Button, Center, Paper, Stack, Text, ThemeIcon, Title } from "@mantine/core";
import { IconArrowRight, IconSquare, IconUsers } from "@tabler/icons-react";
import { useState } from "react";
import { useRoomText } from "../i18n";
import { RoomCodeInput } from "../../../components/ui/RoomGuestLayout";
import { SiteHeader } from "../../landing/components/SiteHeader";

type Issue = "invalid" | "ended" | "throttled" | "unreachable" | "retrying";

function EntryFrame({ children }: { children: React.ReactNode }) {
  return (
    <Stack h="100%" gap={0}>
      <SiteHeader showSource={false} />
      <Center flex={1} px="md" py="xl">
        <Paper w="100%" maw="measureSm" p={{ base: "lg", sm: "xl" }} withBorder radius="lg">
          {children}
        </Paper>
      </Center>
    </Stack>
  );
}

export function GuestEnded({ onReset }: { onReset: () => void }) {
  const copy = useRoomText().guest;
  return (
    <EntryFrame>
      <Stack align="center" gap="md">
        <ThemeIcon size="xl" radius="xl" variant="default"><IconSquare size={22} aria-hidden /></ThemeIcon>
        <Title order={1} size="h2" ta="center">{copy.ended}</Title>
        <Text c="dimmed" ta="center">{copy.endedHelp}</Text>
        <Button leftSection={<IconUsers size={18} aria-hidden />} onClick={onReset}>{copy.joinAnother}</Button>
      </Stack>
    </EntryFrame>
  );
}

export function GuestEntry({ busy, issue, blocked, initialCode, onReset, onJoin }: {
  busy: boolean;
  initialCode: string;
  issue: Issue | null;
  blocked: boolean;
  onReset: () => void;
  onJoin: (value: string) => void;
}) {
  const copy = useRoomText().guest;
  const [input, setInput] = useState(initialCode);
  if (issue === "ended") return <GuestEnded onReset={onReset} />;
  return (
    <EntryFrame>
      <Stack gap="lg">
        <Stack align="center" gap="xs">
          <ThemeIcon size="xl" radius="xl" variant="light" color="green"><IconUsers size={25} aria-hidden /></ThemeIcon>
          <Title order={1} size="h2" ta="center">{copy.title}</Title>
          <Text c="dimmed" ta="center">{copy.hint}</Text>
        </Stack>
        <Stack component="form" gap="sm" onSubmit={(event) => {
          event.preventDefault();
          onJoin(input);
        }}>
          <RoomCodeInput
            label={copy.code}
            placeholder="ABC DEF"
            autoComplete="off"
            autoCapitalize="characters"
            spellCheck={false}
            maxLength={32}
            value={input}
            disabled={busy}
            error={issue === "invalid" ? <span role="alert">{copy.invalid}</span> : undefined}
            onChange={(event) => {
              setInput(event.currentTarget.value);
              if (issue === "invalid") onReset();
            }}
          />
          {issue === "throttled" || issue === "unreachable" || issue === "retrying"
            ? <Text size="sm" c="red" role="alert">{copy[issue]}</Text> : null}
          <Button type="submit" loading={busy} disabled={blocked} rightSection={<IconArrowRight size={18} aria-hidden />}>
            {copy.join}
          </Button>
        </Stack>
        <Text size="xs" c="dimmed" ta="center">{copy.anonymous}</Text>
      </Stack>
    </EntryFrame>
  );
}
