import type { ReactNode } from "react";
import { Container, Stack, Title, type MantineSize } from "@mantine/core";

/** A kit page's column: a title, then its sections. The page itself scrolls (KitRoot page). */
export function PageShell({ title, back, size = "xs", children }: { title?: ReactNode; back?: ReactNode; size?: MantineSize; children: ReactNode }) {
  return (
    <Container size={size} py="xl">
      <Stack gap="lg">
        {back}
        {title ? <Title order={2}>{title}</Title> : null}
        {children}
      </Stack>
    </Container>
  );
}
