import { SegmentedControl } from "@mantine/core";
import { OptionRow } from "../../../components/shared/OptionRow";

/** Mutually exclusive options in a row; the recommended one says so in its label. */
export function Choices<T extends string | number>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: { value: T; label: string }[];
  onChange: (next: T) => void;
}) {
  return (
    <OptionRow label={label}>
      <SegmentedControl
        aria-label={label}
        value={String(value)}
        onChange={(next) => {
          const option = options.find((o) => String(o.value) === next);
          if (option) onChange(option.value);
        }}
        data={options.map((o) => ({ value: String(o.value), label: o.label }))}
      />
    </OptionRow>
  );
}
