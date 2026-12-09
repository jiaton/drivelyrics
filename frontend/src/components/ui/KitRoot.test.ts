import { readFileSync, readdirSync, statSync, existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

// KitRoot imports Mantine's CSS one component at a time; a component used without its
// file renders unstyled. Every component imported from @mantine/core in src/ needs its
// own file (when Mantine ships one) plus the files of the parts it is built from.
const SRC = resolve(__dirname, "../..");
const STYLES = resolve(SRC, "../node_modules/@mantine/core/styles");
const BUILT_FROM: Record<string, string[]> = {
  Modal: ["ModalBase", "Overlay", "Paper", "CloseButton", "UnstyledButton", "ScrollArea"],
  Button: ["UnstyledButton", "Loader"],
  Switch: ["InlineInput"],
  Checkbox: ["InlineInput"],
  SegmentedControl: ["FloatingIndicator"],
  NavLink: ["UnstyledButton"],
  CloseButton: ["UnstyledButton"],
  ActionIcon: ["UnstyledButton", "Loader"],
  Anchor: ["Text"],
  TextInput: ["Input"],
  PasswordInput: ["Input", "ActionIcon"],
  Textarea: ["Input"],
  NumberInput: ["Input", "ActionIcon"],
  Select: ["Input", "Combobox", "Popover", "ScrollArea"],
  Alert: ["CloseButton"],
  Accordion: ["UnstyledButton", "Collapse"],
  PinInput: ["Input", "Group"],
  CopyButton: [],
};

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? files(path) : /\.tsx?$/.test(name) ? [path] : [];
  });
}

describe("KitRoot", () => {
  it("imports the CSS of every Mantine component in use", () => {
    const used = new Set<string>();
    for (const file of files(SRC)) {
      for (const m of readFileSync(file, "utf8").matchAll(/import\s*\{([^}]*)\}\s*from\s*"@mantine\/core"/g)) {
        for (const name of m[1]!.split(",").map((n) => n.trim().replace(/^type\s+/, ""))) {
          if (/^[A-Z]/.test(name)) used.add(name);
        }
      }
    }
    const needed = new Set<string>();
    const add = (name: string) => {
      if (existsSync(join(STYLES, `${name}.css`))) needed.add(name);
      for (const part of BUILT_FROM[name] ?? []) add(part);
    };
    used.forEach(add);
    const kitRoot = readFileSync(resolve(__dirname, "KitRoot.tsx"), "utf8");
    const missing = [...needed].filter((name) => !kitRoot.includes(`@mantine/core/styles/${name}.css"`));
    expect(missing).toEqual([]);
  });
});
