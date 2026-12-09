import { lazy, type ComponentType } from "react";
import { RETRY_MS } from "../../lib/retry";

/**
 * A kit screen, code-split: its module and the kit (KitRoot: Mantine, the theme, the
 * font) load only when it is first shown, so the lyrics screen's chunk never carries
 * Mantine (scripts/check-main-chunk.mjs fails the build if it does). A failed download
 * (a car's network coming up late) is tried again on lib/retry's schedule, for as long as the screen waits.
 * Render it inside <Suspense>.
 */
export function lazyKit<P extends object>(load: () => Promise<ComponentType<P>>, options: { page?: boolean } = {}) {
  return lazy(async () => {
    const [{ KitRoot }, Screen] = await Promise.all([withRetry(() => import("./KitRoot")), withRetry(load)]);
    function Kit(props: P) {
      return (
        <KitRoot page={options.page}>
          <Screen {...props} />
        </KitRoot>
      );
    }
    return { default: Kit };
  });
}

async function withRetry<T>(load: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await load();
    } catch {
      const wait = RETRY_MS[Math.min(attempt, RETRY_MS.length - 1)];
      await new Promise((resolve) => {
        const done = () => {
          clearTimeout(timer);
          window.removeEventListener("online", done);
          resolve(undefined);
        };
        const timer = setTimeout(done, wait);
        window.addEventListener("online", done);
      });
    }
  }
}
