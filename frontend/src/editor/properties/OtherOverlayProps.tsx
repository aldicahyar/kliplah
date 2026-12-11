import type { Overlay } from "../../lib/overlayEdit";
import { formatClock } from "../../lib/subtitleEdit";
import type { EditAction } from "../doc";
import type { Selection } from "../selection";

export interface OtherOverlayPropsView {
  overlay: Overlay;
  locked: boolean;
  dispatch: (a: EditAction) => void;
  onSelect: (s: Selection) => void;
}

export function OtherOverlayProps({
  overlay,
  locked,
  dispatch,
  onSelect,
}: OtherOverlayPropsView) {
  const kindLabel = overlay.type === "arrow" ? "Panah" : "Emoji";
  return (
    <div className="editor-props-body">
      <h2 className="editor-lib-heading caps">{kindLabel}</h2>
      <p className="key-footnote tabular">
        {`Tampil: ${formatClock(overlay.start)} – ${formatClock(overlay.end)}`}
      </p>
      <p className="key-footnote">Panah dan emoji terlihat setelah render.</p>
      <button
        type="button"
        className="editor-btn"
        disabled={locked}
        onClick={() => {
          dispatch({ type: "removeOverlay", id: overlay.id });
          onSelect(null);
        }}
      >
        Hapus
      </button>
    </div>
  );
}
