import { Button, Group } from "@mantine/core";
import { IconChevronLeft } from "@tabler/icons-react";

/** "Back" at the top of a page. */
export function BackButton({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <Group>
      <Button variant="subtle" color="gray" px="xs" leftSection={<IconChevronLeft size={18} />} onClick={onClick}>
        {label}
      </Button>
    </Group>
  );
}
