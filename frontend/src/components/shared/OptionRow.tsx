import type { ReactNode } from "react";
import { Flex, Text } from "@mantine/core";

/** A label and its control: side by side, or the control under the label on a phone. */
export function OptionRow({ label, children }: { label: ReactNode; children: ReactNode }) {
  return (
    <Flex direction={{ base: "column", xs: "row" }} justify="space-between" align={{ base: "stretch", xs: "center" }} gap="xs">
      <Text>{label}</Text>
      {children}
    </Flex>
  );
}
