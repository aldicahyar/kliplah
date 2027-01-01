import {
  availableLayouts,
  findSegmentIndexAt,
  LAYOUT_LABELS,
} from "../../lib/layoutEdit";
import type { DocContext, EditAction, EditDoc } from "../doc";
import type { Selection } from "../selection";

export interface LayoutLibraryProps {
  doc: EditDoc;
  ctx: DocContext;
  locked: boolean;
  playerTime: number;
  selection: Selection;
  dispatch: (action: EditAction) => void;
  /** Absent while the clip cannot be changed. */
  onOpenSplit?: (index: number, playerTime: number) => void;
}

export function LayoutLibrary({
  doc,
  ctx,
  locked,
  playerTime,
  selection,
  dispatch,
  onOpenSplit,
}: LayoutLibraryProps) {
  const layouts = availableLayouts(ctx.hasFacecam);
  const targetIndex =
    selection?.kind === "part"
      ? selection.index
      : Math.max(0, findSegmentIndexAt(doc.layout_segments, playerTime));
  const activeSeg = doc.layout_segments[targetIndex];
  const hasUserOverride = doc.layout_segments.some((s) => s.user_override);
  const canRestoreAuto = hasUserOverride && Boolean(ctx.autoLayout && ctx.autoLayout.length > 0);

  return (
    <div className="editor-lib-section">
      <h2 className="editor-lib-heading caps">Bingkai bagian</h2>
      <div className="editor-preset-list">
        {layouts.map((layout) => {
          const isCurrent = activeSeg?.layout === layout;
          return (
            <button
              key={layout}
              type="button"
              className={`editor-preset-btn${isCurrent ? " is-active" : ""}`}
              disabled={locked || !activeSeg || activeSeg.layout === "stack"}
              onClick={() =>
                dispatch({ type: "setPartLayout", index: targetIndex, layout })
              }
            >
              {LAYOUT_LABELS[layout]}
            </button>
          );
        })}
        <button
          type="button"
          className={`editor-preset-btn${activeSeg?.layout === "people_split" ? " is-active" : ""}`}
          aria-pressed={activeSeg?.layout === "people_split"}
          disabled={locked || !onOpenSplit || !activeSeg || activeSeg.layout === "stack"}
          onClick={() => onOpenSplit?.(targetIndex, playerTime)}
        >
          {LAYOUT_LABELS.people_split}
        </button>
      </div>

      <h3 className="editor-lib-subheading caps">Seluruh klip</h3>
      <div className="editor-lib-actions">
        <button
          type="button"
          className="editor-btn"
          disabled={locked}
          onClick={() => dispatch({ type: "wholeClipLayout", kind: "full" })}
        >
          Seluruh klip: Penuh
        </button>
        <button
          type="button"
          className="editor-btn"
          disabled={locked}
          onClick={() => dispatch({ type: "wholeClipLayout", kind: "face" })}
        >
          Seluruh klip: Wajah
        </button>
        <button
          type="button"
          className="editor-btn"
          disabled={locked || !canRestoreAuto}
          onClick={() => dispatch({ type: "restoreAutoLayout" })}
        >
          Kembalikan bingkai otomatis
        </button>
      </div>
    </div>
  );
}
