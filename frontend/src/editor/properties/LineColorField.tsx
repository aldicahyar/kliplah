import { useEffect, useRef, useState } from "react";

const QUICK_COLORS = [
  { color: "#FFFFFF", name: "Putih" },
  { color: "#FF8FC7", name: "Merah muda" },
  { color: "#8FD3FF", name: "Biru muda" },
  { color: "#FFE14D", name: "Kuning" },
];
/** The color picker reports every shade passed over; only the one it rests on becomes an undo step. */
const PICK_DELAY_MS = 400;

export interface LineColorFieldProps {
  /** Accessible name of the group. */
  label: string;
  /** Undefined while the line follows the style. */
  color: string | undefined;
  locked: boolean;
  onPick: (color: string | null) => void;
}

/** Color of one subtitle line. Give it the id of the line as `key`: it saves a color that is still being picked. */
export function LineColorField({ label, color, locked, onPick }: LineColorFieldProps) {
  const [draft, setDraft] = useState<string | null>(null);
  const draftRef = useRef<string | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const onPickRef = useRef(onPick);
  onPickRef.current = onPick;

  const setPending = (value: string | null) => {
    clearTimeout(timerRef.current);
    draftRef.current = value;
    setDraft(value);
  };
  const flush = () => {
    const pending = draftRef.current;
    if (pending === null) return;
    setPending(null);
    onPickRef.current(pending);
  };
  const pick = (value: string | null) => {
    setPending(null);
    onPick(value);
  };

  useEffect(
    () => () => {
      clearTimeout(timerRef.current);
      if (draftRef.current !== null) onPickRef.current(draftRef.current);
    },
    [],
  );

  const current = (draft ?? color)?.toUpperCase();
  return (
    <div className="line-color" role="group" aria-label={label}>
      <button
        type="button"
        className="editor-btn"
        aria-pressed={current === undefined}
        disabled={locked}
        onClick={() => pick(null)}
      >
        Ikuti gaya
      </button>
      {QUICK_COLORS.map((quick) => (
        <button
          key={quick.color}
          type="button"
          className="line-color-swatch"
          style={{ backgroundColor: quick.color }}
          title={quick.name}
          aria-label={quick.name}
          aria-pressed={current === quick.color}
          disabled={locked}
          onClick={() => pick(quick.color)}
        />
      ))}
      <label className="line-color-free">
        <span>Warna bebas</span>
        <input
          type="color"
          value={current ?? QUICK_COLORS[0].color}
          disabled={locked}
          onChange={(e) => {
            setPending(e.target.value.toUpperCase());
            timerRef.current = setTimeout(flush, PICK_DELAY_MS);
          }}
          onBlur={flush}
        />
      </label>
    </div>
  );
}
