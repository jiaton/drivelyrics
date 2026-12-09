import { createTheme, type CSSVariablesResolver, type MantineColorsTuple } from "@mantine/core";

/*
 * The theme: the only place a style is defined for kit screens (owner's pick 2026-11-25,
 * "Spotify classic"). Mantine's own type scale and spacing; changed here only what the
 * look needs. The lyrics screen does not use it (see components/ui/KitRoot.tsx).
 */

/** Spotify-like green; shade 6 is #1db954 (black text on it, via autoContrast). */
const green: MantineColorsTuple = ["#e6fbee", "#c9f2d8", "#97e5b3", "#62d88c", "#38cd6b", "#1ed760", "#1db954", "#169c45", "#118a3c", "#067530"];

const dark: MantineColorsTuple = [
  "#f2f2f2", // text
  "#c4c4c4",
  "#b3b3b3", // dimmed
  "#8a8a8a",
  "#535353", // borders
  "#3e3e3e", // hover
  "#282828", // inputs
  "#121212", // surfaces: dialogs, Paper (one step above the page)
  "#0b0b0b",
  "#000000",
];

/** The page: the lyrics screen's own background (tokens.css --color-bg), so every screen is the same black. */
const page = "#05070a";

/** Passed to MantineProvider (KitRoot): the page background is Mantine's body color. */
export const cssVariablesResolver: CSSVariablesResolver = () => ({
  variables: {},
  light: {},
  dark: { "--mantine-color-body": page },
});

/** Shipped with the app (@fontsource-variable/inter, latin subset ~48 kB), then system fonts (CJK comes from these). */
const fontFamily = "'Inter Variable', 'Segoe UI', system-ui, sans-serif";

export const theme = createTheme({
  fontFamily,
  headings: {
    fontFamily,
    // The public pages' display sizes (landing hero, section titles); h2 is also every page's title.
    sizes: {
      h1: { fontSize: "clamp(2.6rem, 5.6vw, 4.4rem)", lineHeight: "1.05" },
      h2: { fontSize: "clamp(1.6rem, 3vw, 2.2rem)", lineHeight: "1.2" },
    },
  },
  colors: { dark, green },
  // Mantine's spacing steps plus a few named ones the screens need, so no raw numbers
  // sit in props (lint). Width props (w, maw, miw) resolve through this scale too. No
  // hyphen inside a key: Mantine's resolver drops the first "-" (it reads "-md" as a
  // negative md), so "measure-sm" was looked up as "measuresm" and emitted as the raw
  // text, an invalid max-width the browser ignored. theme/spacing.test.ts checks every
  // key and every use in src/.
  spacing: {
    "3xs": "0.125rem", // 2 px: a title over its subtitle
    "2xs": "0.25rem", // 4 px: label/value pairs, tight rows
    rowText: "2.875rem", // 46 px: where a SongRow's text starts (NavLink padding + its left icon + gap); the search preview lines up with it
    field: "8.75rem", // a number field (limits on /feed)
    fieldLg: "12rem", // a name field next to its button
    chip: "1.875rem", // 30 px: a ToggleChip's height (Button xs), for a slot that holds one or a line of text
    roomGuestPanel: "min(21rem, calc(100vw - 2rem))",
    measureSm: "26.25rem", // short centred text, the sign-in column
    measure: "35rem", // a hero paragraph
    measureLg: "40rem", // a band's lead paragraph
  },
  primaryColor: "green",
  primaryShade: 6,
  autoContrast: true,
  defaultRadius: "xl",
  components: {
    // Portals (dialogs, dropdowns) get the class that scopes the kit's base styles (theme/kit.css).
    Portal: { defaultProps: { className: "kit" } },
    Button: { defaultProps: { radius: "xl" } },
    // Custom markers share the row with content that must shrink to the list width.
    List: {
      styles: {
        itemWrapper: { maxWidth: "100%" },
        itemIcon: { flexShrink: 0 },
        itemLabel: { minWidth: 0 },
      },
    },
    // Cards sit a step above the page (Mantine's default would be the page color itself).
    Paper: { styles: { root: { backgroundColor: "var(--mantine-color-dark-7)" } } },
    // Text fields at the pre-kit height (~42 px) and body text size, not Mantine's compact sm.
    TextInput: { defaultProps: { size: "md" } },
    PasswordInput: { defaultProps: { size: "md" } },
    NumberInput: { defaultProps: { size: "md" } },
    // Spotify's filter chips: the chosen one is a white pill with black text.
    SegmentedControl: { defaultProps: { radius: "xl", color: "gray.0", autoContrast: true } },
    // Every switch here is a settings row: label on the left at body size, switch at the far
    // right. Size md (46×24) is the pre-kit toggle's touch size (44×26); Mantine's default sm
    // (38×20) was a touch regression in the car. Row hints at sm, not xs (pre-kit: 12.8 px).
    Switch: {
      defaultProps: { labelPosition: "left", size: "md" },
      styles: {
        body: { justifyContent: "space-between" },
        labelWrapper: { flex: 1 },
        label: { fontSize: "var(--mantine-font-size-md)" },
        description: { fontSize: "var(--mantine-font-size-sm)" },
      },
    },
    // Lists scroll vertically only: an autosized area would otherwise widen to its longest
    // (truncated) line and push the row ends out of a phone-wide dialog.
    ScrollArea: { defaultProps: { scrollbars: "y", type: "auto" }, styles: { content: { minWidth: "100%" } } },
    Modal: {
      // No scroll lock: the body never scrolls here (index.css), and the lock's touch
      // handler threw when a tap in a dialog navigated away (the dialog unmounted mid-tap).
      defaultProps: { radius: "lg", centered: true, lockScroll: false, overlayProps: { backgroundOpacity: 0.7 } },
      styles: {
        content: { backgroundColor: "var(--mantine-color-dark-7)" },
        header: { backgroundColor: "var(--mantine-color-dark-7)" },
        title: { fontWeight: 600, fontSize: "var(--mantine-font-size-lg)" },
      },
    },
  },
});
