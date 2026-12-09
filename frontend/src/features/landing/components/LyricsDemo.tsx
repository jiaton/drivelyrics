import { useEffect, useState } from "react";
import { Box, Group, Paper, Text } from "@mantine/core";
import { useI18n } from "../../../i18n";
import "./LyricsDemo.css";

const STEP_MS = 2400;
const LINE_PX = 80; // keep in sync with .demo-line height in LyricsDemo.css

/**
 * A miniature of the real lyrics screen: invented English lyrics (no real song's text
 * on a public page, and no translation line — owner's call) stepping line by line, the
 * current one lit.
 * One state change every 2.4s and a CSS transform — nothing per frame, so it's as cheap
 * on a car's browser as the real view. Stands still for prefers-reduced-motion.
 */
export function LyricsDemo() {
  const { t } = useI18n();
  const lines = t.demo.lines;
  const [active, setActive] = useState(1);

  useEffect(() => {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const id = window.setInterval(() => setActive((i) => (i + 1) % lines.length), STEP_MS);
    return () => window.clearInterval(id);
  }, [lines.length]);

  return (
    <Paper withBorder radius="lg" shadow="xl" aria-hidden>
      <Group gap="xs" px="md" py="sm">
        <Box w={8} h={8} bg="green" bdrs="xl" />
        <Text size="sm" c="dimmed">
          Night Drive — The Passengers
        </Text>
      </Group>
      <div className="demo-viewport">
        <div className="demo-lines" style={{ transform: `translateY(${-active * LINE_PX}px)` }}>
          {lines.map((line, i) => (
            <div key={i} className={i === active ? "demo-line active" : "demo-line"}>
              {line}
            </div>
          ))}
        </div>
      </div>
    </Paper>
  );
}
