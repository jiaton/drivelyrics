import type { ReactNode } from "react";
import { Box, Container, Flex, Group } from "@mantine/core";
import { LanguageChoice } from "../../../components/shared/LanguageChoice";
import { Brand } from "./Brand";
import { GitHubLink } from "./GitHubLink";

/** The public pages' top bar: brand on the left; page links, language and source on the right. */
export function SiteHeader({ children, showSource = true }: { children?: ReactNode; showSource?: boolean }) {
  return (
    <Container size="lg" w="100%" py="md">
      <Group justify="space-between" wrap="nowrap">
        <Brand />
        {/* Flex, not Group: Group's gap isn't responsive. */}
        <Flex gap={{ base: "2xs", xs: "sm" }} align="center" wrap="nowrap">
          {children}
          <LanguageChoice size="xs" />
          {showSource ? <Box visibleFrom="xs"><GitHubLink /></Box> : null}
        </Flex>
      </Group>
    </Container>
  );
}
