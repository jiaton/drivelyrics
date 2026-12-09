// Flat config. Run: npm run lint (part of the gate).
import js from "@eslint/js";
import tseslint from "typescript-eslint";
import reactHooks from "eslint-plugin-react-hooks";
import globals from "globals";

// The look comes from the theme (src/theme/) through the kit's components and props;
// only components/ui/ (thin kit wrappers, the pre-kit screens' primitives) may style.
const NO_HAND_STYLING = {
  "no-restricted-syntax": [
    "error",
    {
      selector: "JSXAttribute[name.name=/^(style|className)$/]",
      message: "No style/className in screen code: use Mantine components and props; a new look goes in src/theme/theme.ts or components/ui/.",
    },
    {
      // Spacing and size props take the theme's named steps (gap="xs", maw="measure",
      // Container size="sm"), never raw numbers — 0 is fine. Icon sizes are exempt.
      selector:
        "JSXOpeningElement[name.name!=/^Icon/] > JSXAttribute[name.name=/^(gap|rowGap|columnGap|p|px|py|pt|pb|pl|pr|ps|pe|m|mx|my|mt|mb|ml|mr|ms|me|w|h|miw|maw|mih|mah|fz|lh|size|spacing|verticalSpacing|horizontalSpacing|radius|bdrs|top|left|right|bottom|inset)$/] Literal[raw=/^(?!0$)-?[0-9.]+$/]",
      message: "No raw number in a spacing/size prop: use the theme's named steps (or add one to src/theme/theme.ts).",
    },
  ],
};

// The lyrics screen stays hand-tuned and kit-free: it is the car's first load (its chunk
// must not carry Mantine; scripts/check-main-chunk.mjs) and LyricsView's scroll engine is
// tuned for the car's weak GPU (see AGENTS.md, "how the scroll stays smooth").
const LYRICS_SCREEN = [
  "src/features/now-playing/components/LyricsView.tsx",
  "src/features/now-playing/components/NowPlayingScreen.tsx",
  "src/features/now-playing/components/NoPlayerScreen.tsx",
  "src/features/now-playing/components/LyricsHeaderActions.tsx",
  "src/features/now-playing/components/RefreshIsland.tsx",
  "src/features/now-playing/components/SourceGlyph.tsx",
  "src/features/now-playing/components/SyncOffsetControl.tsx",
];

// The landing page's lyrics demo: a miniature of the lyrics screen above, animated the
// same way (one CSS transform per step, nothing per frame), so it keeps its own small CSS.
const HAND_TUNED = ["src/features/landing/components/LyricsDemo.tsx"];

export default tseslint.config(
  { ignores: ["dist", "node_modules", "src/lib/api-types.ts"] },
  {
    files: ["**/*.{ts,tsx}"],
    extends: [js.configs.recommended, ...tseslint.configs.recommended],
    languageOptions: { ecmaVersion: 2022, globals: { ...globals.browser, ...globals.node } },
    plugins: { "react-hooks": reactHooks },
    rules: {
      "react-hooks/rules-of-hooks": "error",
      "react-hooks/exhaustive-deps": "warn",
      ...NO_HAND_STYLING,
    },
  },
  {
    files: ["src/components/ui/**", "src/theme/**", ...LYRICS_SCREEN, ...HAND_TUNED],
    rules: { "no-restricted-syntax": "off" },
  },
  {
    // Nothing on the first load may import the kit directly (lazyKit does it).
    files: ["src/main.tsx", "src/App.tsx", ...LYRICS_SCREEN],
    rules: { "no-restricted-imports": ["error", { patterns: ["@mantine/*", "@tabler/*", "@fontsource*", "**/KitRoot"] }] },
  },
);
