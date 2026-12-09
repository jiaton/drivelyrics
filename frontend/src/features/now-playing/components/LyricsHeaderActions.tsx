import { navigate } from "../../../lib/nav";
import { useI18n } from "../../../i18n";
import { lazyKit } from "../../../components/ui/lazyKit";

export const LyricsSettings = lazyKit(() => import("../../preferences/components/SettingsModal").then((m) => m.SettingsModal));

export function ListenIcon({ size = 20 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden>
      <rect x="9" y="3" width="6" height="11" rx="3" />
      <path d="M5 11a7 7 0 0 0 14 0M12 18v3" />
    </svg>
  );
}

export function SearchIcon({ size = 20 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden>
      <circle cx="10.5" cy="10.5" r="6.5" />
      <path d="M15.5 15.5 21 21" />
    </svg>
  );
}

export function LyricsHeaderActions({ onOpenSettings }: { onOpenSettings: () => void }) {
  const { t } = useI18n();
  return (
    <>
      <button onClick={() => navigate("/listen")} aria-label={t.app.openListen} title={t.app.openListen} className="np-icon-button">
        <ListenIcon />
      </button>
      <button onClick={() => navigate("/search")} aria-label={t.app.openSearch} title={t.app.openSearch} className="np-icon-button">
        {/* An SVG, not a glyph: the car browser's fonts may not have one. */}
        <SearchIcon />
      </button>
      <button onClick={onOpenSettings} aria-label={t.app.openSettings} title={t.app.openSettings} className="np-icon-button">
        {/* Tabler's "settings" outline, inline like its neighbours (no icon library in this chunk). */}
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
          <path d="M10.325 4.317c.426 -1.756 2.924 -1.756 3.35 0a1.724 1.724 0 0 0 2.573 1.066c1.543 -.94 3.31 .826 2.37 2.37a1.724 1.724 0 0 0 1.065 2.572c1.756 .426 1.756 2.924 0 3.35a1.724 1.724 0 0 0 -1.066 2.573c.94 1.543 -.826 3.31 -2.37 2.37a1.724 1.724 0 0 0 -2.572 1.065c-.426 1.756 -2.924 1.756 -3.35 0a1.724 1.724 0 0 0 -2.573 -1.066c-1.543 .94 -3.31 -.826 -2.37 -2.37a1.724 1.724 0 0 0 -1.065 -2.572c-1.756 -.426 -1.756 -2.924 0 -3.35a1.724 1.724 0 0 0 1.066 -2.573c-.94 -1.543 .826 -3.31 2.37 -2.37c1 .608 2.296 .07 2.572 -1.065z" />
          <circle cx="12" cy="12" r="3" />
        </svg>
      </button>
    </>
  );
}
