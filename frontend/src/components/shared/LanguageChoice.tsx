import { SegmentedControl, type MantineSize } from "@mantine/core";
import { useI18n, type Lang } from "../../i18n";

const LANGUAGES: { value: Lang; label: string }[] = [
  { value: "en", label: "EN" },
  { value: "zh", label: "中文" },
];

/** EN / 中文 (device-level, remembered in localStorage by i18n). */
export function LanguageChoice({ size }: { size?: MantineSize }) {
  const { t, lang, setLang } = useI18n();
  return (
    <SegmentedControl
      aria-label={t.language}
      size={size}
      value={lang}
      onChange={(value) => {
        const next = LANGUAGES.find((l) => l.value === value);
        if (next) setLang(next.value);
      }}
      data={LANGUAGES}
    />
  );
}
