// This tab's id for the room lease (on the first load: the room probe sends it).
const TAB_KEY = "room-host-tab";
let documentTabId: string | undefined;
function newTabId() {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function readTabId() {
  try { return sessionStorage.getItem(TAB_KEY) ?? newTabId(); }
  catch { return newTabId(); }
}

function rememberTab(id: string) {
  documentTabId = id;
  try { sessionStorage.setItem(TAB_KEY, id); } catch { /* in-memory only */ }
  return id;
}

/** A newly opened tab can inherit a copy of its opener's sessionStorage. A Web Lock
 * keeps those two live documents from presenting the same tab ID to the server. */
let tabRequest: Promise<string> | undefined;
export function hostTab() {
  tabRequest ??= (async () => {
    const candidate = documentTabId ?? readTabId();
    if (!navigator.locks) return rememberTab(candidate);
    return new Promise<string>((resolve) => {
      void navigator.locks.request(`room-host:${candidate}`, { ifAvailable: true }, (lock) => {
        if (!lock) {
          resolve(rememberTab(newTabId()));
          return;
        }
        resolve(rememberTab(candidate));
        // Held until this document is discarded. Reload releases it automatically.
        return new Promise<void>(() => undefined);
      }).catch(() => resolve(rememberTab(candidate)));
    });
  })();
  return tabRequest;
}
