import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DEFAULT_THEME, STYlE_PROPS_DATA, defaultCssVariablesResolver, mergeMantineTheme, parseStyleProps } from "@mantine/core";
import { describe, expect, it } from "vitest";
import { theme } from "./theme";

// Spacing/width props go through Mantine's spacing resolver, which silently passes an
// unknown key through as raw text (`max-width: measure-sm`, ignored by the browser):
// a hyphenated theme key did exactly that. Run the real resolver over the theme's keys
// and over every such prop value written in src/.

const merged = mergeMantineTheme(DEFAULT_THEME, theme);
const SPACING_PROPS = Object.entries(STYlE_PROPS_DATA)
  .filter(([, d]) => d.type === "spacing")
  .map(([prop]) => prop);

const resolve = (prop: string, value: string) => {
  const { inlineStyles } = parseStyleProps({ styleProps: { [prop]: value }, theme: merged, data: STYlE_PROPS_DATA });
  return Object.values(inlineStyles)[0];
};

describe("theme spacing keys", () => {
  const keys = Object.keys(theme.spacing ?? {});

  it.each(keys)("%s resolves to its CSS variable in w, maw, miw and p", (key) => {
    for (const prop of ["w", "maw", "miw", "p"]) {
      expect(resolve(prop, key), `${prop}="${key}"`).toBe(`var(--mantine-spacing-${key})`);
    }
  });

  it.each(keys)("--mantine-spacing-%s is emitted with the theme's value", (key) => {
    const vars = defaultCssVariablesResolver(merged).variables as Record<string, string>;
    expect(vars[`--mantine-spacing-${key}`]).toBeDefined();
  });
});

describe("spacing props written in src/", () => {
  const files = readdirSync(join(__dirname, ".."), { recursive: true, encoding: "utf8" })
    .filter((f) => f.endsWith(".tsx"))
    .map((f) => join(__dirname, "..", f));
  // prop="value" and the string values of a responsive prop={{ base: "lg", md: "xl" }}.
  const PROP = new RegExp(`\\s(${SPACING_PROPS.join("|")})=(?:"([^"]*)"|\\{\\{([^}]*)\\}\\})`, "g");
  const uses: [string, string, string][] = [];
  for (const file of files) {
    for (const m of readFileSync(file, "utf8").matchAll(PROP)) {
      const values = m[2] !== undefined ? [m[2]] : [...m[3].matchAll(/"([^"]*)"/g)].map((v) => v[1]);
      for (const value of values) uses.push([file.split("/src/")[1], m[1], value]);
    }
  }

  it("finds the uses (the scan itself works)", () => {
    expect(uses.some(([, prop, value]) => prop === "maw" && value === "measureSm")).toBe(true);
  });

  it("every value resolves to a theme variable or a CSS length", () => {
    const bad = uses.filter(([, prop, value]) => {
      const out = String(resolve(prop, value));
      return !(out.startsWith("var(") || out.startsWith("calc(") || /^(auto|[\d.]+(%|vh|vw|dvh|svh|rem|em|px))$/.test(out));
    });
    expect(bad.map(([file, prop, value]) => `${file}: ${prop}="${value}" → ${resolve(prop, value)}`)).toEqual([]);
  });

  // gap/spacing are component props (Stack, Group, SimpleGrid), not style props: they
  // become var(--mantine-spacing-<value>) whatever the value, so the value must be a key.
  it("every gap/spacing value is a theme spacing key", () => {
    const GAP = /\s(gap|rowGap|columnGap|spacing|verticalSpacing)=(?:"([^"]*)"|\{\{([^}]*)\}\})/g;
    const bad: string[] = [];
    for (const file of files) {
      for (const m of readFileSync(file, "utf8").matchAll(GAP)) {
        const values = m[2] !== undefined ? [m[2]] : [...m[3].matchAll(/"([^"]*)"/g)].map((v) => v[1]);
        for (const value of values) if (!(value in merged.spacing)) bad.push(`${file.split("/src/")[1]}: ${m[1]}="${value}"`);
      }
    }
    expect(bad).toEqual([]);
  });
});
