// After `vite build`: the lyrics screen's chunk (the entry, and everything index.html
// preloads) must not carry the UI kit — kit screens are code-split (components/ui/lazyKit).
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const dist = resolve(import.meta.dirname, "../dist");
const html = readFileSync(resolve(dist, "index.html"), "utf8");
const scripts = [...html.matchAll(/(?:src|href)="\/(assets\/[^"]+\.(?:js|css))"/g)].map((m) => m[1]);
// Asset names are left out: the lazy loader lists the kit's chunk files by name.
const code = (file) => readFileSync(resolve(dist, file), "utf8").replace(/assets\/[\w.-]+/g, "");
const offenders = scripts.filter((file) => /mantine|Inter Variable/i.test(code(file)));
if (offenders.length) {
  console.error(`The kit leaked into the first load: ${offenders.join(", ")}. Load kit screens with lazyKit().`);
  process.exit(1);
}
console.log(`check-main-chunk: no kit code in ${scripts.join(", ")}`);
