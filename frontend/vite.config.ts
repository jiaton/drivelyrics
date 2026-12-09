import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";

// The UI kit (Mantine and every package it is built on) goes into ONE lazy chunk, "kit":
// the first kit screen on a flaky car network is then a handful of requests (kit, KitRoot,
// the screen and a few small shared parts), not ~60 tiny files where any one failing
// fails the import. The lyrics screen never loads it (scripts/check-main-chunk.mjs).
// React has its own chunk ("react", preloaded with the entry): Rollup moves a manual
// chunk's unassigned dependencies into it, so without that React would land in "kit"
// and the first load would need the kit. Our own source stays out of "kit" for the
// same reason (it imports i18n/api, which the lyrics screen shares).
const KIT_PACKAGES =
  /\/node_modules\/(@mantine|@tabler|@floating-ui|react-remove-scroll|react-remove-scroll-bar|react-style-singleton|use-callback-ref|use-sidecar|get-nonce|detect-node-es|react-textarea-autosize|use-composed-ref|use-latest|use-isomorphic-layout-effect|react-number-format|clsx|tslib|@fontsource-variable)\//;
const REACT = /\/node_modules\/(react|react-dom|scheduler)\//;

export default defineConfig({
  plugins: [react()],
  server: {
    proxy: {
      "/api": "http://localhost:8000",
    },
  },
  build: {
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (REACT.test(id)) return "react";
          if (KIT_PACKAGES.test(id)) return "kit";
        },
      },
    },
  },
  test: {
    environment: "node",
  },
});
