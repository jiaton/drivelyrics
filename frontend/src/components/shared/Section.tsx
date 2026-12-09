import type { ReactNode } from "react";
import { Divider, Stack, Text, Title } from "@mantine/core";

/** A titled part of a settings page, with an optional hint under the title. */
export function Section({ title, hint, children }: { title: ReactNode; hint?: ReactNode; children?: ReactNode }) {
  return (
    <Stack gap="sm">
      <Divider />
      <Title order={4}>{title}</Title>
      {hint ? <Text c="dimmed">{hint}</Text> : null}
      {children}
    </Stack>
  );
}
