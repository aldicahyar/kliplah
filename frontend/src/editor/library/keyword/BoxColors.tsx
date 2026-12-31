const MIN_COLORS = 2;
/** The first three are filled in when the colors are turned on, the rest are offered by "Tambah warna". */
const OFFERED_COLORS = ["#FFD21F", "#FF8FC7", "#8FD3FF", "#7BE495", "#FF9F43", "#C9A7FF"];
const FIRST_COLORS = 3;

export interface BoxColorsProps {
  /** Empty while every keyword box has the same color. */
  colors: string[];
  locked: boolean;
  onPreview: (colors: string[]) => void;
  onCommit: (colors: string[]) => void;
}

/** Colors that the keyword boxes take in turn. */
export function BoxColors({ colors, locked, onPreview, onCommit }: BoxColorsProps) {
  const change = (next: string[]) => {
    onPreview(next);
    onCommit(next);
  };
  return (
    <div className="box-colors" role="group" aria-label="Warna kotak kata kunci">
      <label className="editor-check-row">
        <input
          type="checkbox"
          checked={colors.length > 0}
          disabled={locked}
          onChange={(e) => change(e.target.checked ? OFFERED_COLORS.slice(0, FIRST_COLORS) : [])}
        />
        <span>Ganti warna tiap kata kunci</span>
      </label>
      {colors.map((color, index) => (
        // The rows hold no state of their own and never change places, so the position is a stable key.
        <div key={index} className="box-colors-row">
          <label className="editor-field">
            <span>{`Warna kotak ${index + 1}`}</span>
            <input
              type="color"
              value={color}
              disabled={locked}
              onChange={(e) => onPreview(colors.map((old, i) => (i === index ? e.target.value.toUpperCase() : old)))}
              onBlur={() => onCommit(colors)}
            />
          </label>
          <button
            type="button"
            className="editor-btn"
            aria-label={`Hapus warna kotak ${index + 1}`}
            disabled={locked || colors.length <= MIN_COLORS}
            onClick={() => change(colors.filter((_, i) => i !== index))}
          >
            Hapus
          </button>
        </div>
      ))}
      {colors.length > 0 && colors.length < OFFERED_COLORS.length ? (
        <button
          type="button"
          className="editor-btn"
          disabled={locked}
          onClick={() => change([...colors, OFFERED_COLORS[colors.length]])}
        >
          Tambah warna
        </button>
      ) : null}
    </div>
  );
}
