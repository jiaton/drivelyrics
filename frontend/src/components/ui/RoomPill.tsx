import "./RoomPill.css";

/** The lyrics screen's "Sharing · 3" (共享中 · 3) pill (hand-made: the lyrics screen loads no kit).
 *  It sits in `.np-header`; the header wraps it to its own row on phones. */
export function RoomPill({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <div className="np-room-actions">
      <button type="button" className="np-room-pill" onClick={onClick}>
        {label}
      </button>
    </div>
  );
}
