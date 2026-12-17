import type { DocContext, EditAction, EditDoc } from "../doc";
import { nearestJoinIndex, zoomAddability } from "../doc";
import { setEffectDragData } from "../effectUi";
import { nextOverlayId } from "../ids";
import type { Selection } from "../selection";
import { ZoomMotionIcon } from "../effectIcons";
import {
  TRANSITION_DEFAULT_DURATION,
  TRANSITION_LABELS,
  TRANSITION_TYPES,
  ZOOM_MOTION_LABELS,
  ZOOM_MOTIONS,
  type TransitionType,
  type ZoomMotion,
} from "../videoEffects";

function TransitionTypeIcon({ type }: { type: TransitionType }) {
  return (
    <svg
      width={18}
      height={18}
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      className="editor-fx-icon"
      aria-hidden="true"
    >
      {type === "dip_black" ? (
        <path d="M2 5 L10 15 L18 5" />
      ) : type === "dip_white" ? (
        <path d="M2 15 L10 5 L18 15" />
      ) : type === "flash" ? (
        <>
          <path d="M10 2 V18" />
          <path d="M3 10 H17" />
          <path d="M5 5 L15 15" />
          <path d="M15 5 L5 15" />
        </>
      ) : (
        <>
          <path d="M3 6 L8 10 L3 14" />
          <path d="M17 6 L12 10 L17 14" />
        </>
      )}
    </svg>
  );
}

export interface EffectLibraryProps {
  doc: EditDoc;
  ctx: DocContext;
  locked: boolean;
  playerTime: number;
  selection: Selection;
  onSelect: (sel: Selection) => void;
  dispatch: (action: EditAction) => void;
}

const ZOOM_DISABLED_REASONS: Record<"inside" | "noRoom" | "cap", string> = {
  inside: "Sudah ada zoom di posisi ini",
  noRoom: "Ruang kosong kurang dari 0,2 detik",
  cap: "Batas 30 zoom per klip",
};

/**
 * Editorial library tab for adding zoom blocks and frame-join transitions.
 */
export function EffectLibrary({
  doc,
  ctx,
  locked,
  playerTime,
  selection,
  onSelect,
  dispatch,
}: EffectLibraryProps) {
  const addability = zoomAddability(doc, playerTime, ctx.duration);
  const zoomDisabled = locked || !addability.ok;
  const hasJoins = doc.layout_segments.length >= 2;
  const transDisabled = locked || !hasJoins;

  const selectedTransition =
    selection?.kind === "transition"
      ? (doc.layout_segments[selection.index]?.transition ?? null)
      : null;

  const handleAddZoom = (motion: ZoomMotion) => {
    if (zoomDisabled) return;
    const id = nextOverlayId();
    dispatch({ type: "addZoom", t: playerTime, motion, id });
    onSelect({ kind: "effect", id });
  };

  const handleSetTransition = (type: TransitionType) => {
    if (transDisabled) return;
    const idx = nearestJoinIndex(doc.layout_segments, playerTime);
    if (idx === null) return;
    dispatch({
      type: "setTransition",
      index: idx,
      transition: { type, duration: TRANSITION_DEFAULT_DURATION[type] },
    });
    onSelect({ kind: "transition", index: idx });
  };

  return (
    <div className="editor-lib-panel">
      <section className="editor-fx-section">
        <h2 className="editor-lib-heading caps">Zoom</h2>
        <div className="editor-fx-grid">
          {ZOOM_MOTIONS.map((motion) => (
            <button
              key={motion}
              type="button"
              className="editor-sticker-shape-tile"
              disabled={zoomDisabled}
              draggable={!zoomDisabled}
              onClick={() => handleAddZoom(motion)}
              onDragStart={(e) => {
                if (zoomDisabled) {
                  e.preventDefault();
                  return;
                }
                setEffectDragData(e, { kind: "zoom", motion });
              }}
            >
              <ZoomMotionIcon motion={motion} size={18} />
              <span className="editor-sticker-shape-label">{ZOOM_MOTION_LABELS[motion]}</span>
            </button>
          ))}
        </div>
        {!addability.ok ? (
          <p className="key-footnote" role="status">
            {ZOOM_DISABLED_REASONS[addability.reason]}
          </p>
        ) : null}
      </section>

      <section className="editor-fx-section">
        <h2 className="editor-lib-heading caps">Transisi</h2>
        <div className="editor-fx-grid">
          {TRANSITION_TYPES.map((type) => (
            <button
              key={type}
              type="button"
              className="editor-sticker-shape-tile"
              disabled={transDisabled}
              draggable={!transDisabled}
              onClick={() => handleSetTransition(type)}
              onDragStart={(e) => {
                if (transDisabled) {
                  e.preventDefault();
                  return;
                }
                setEffectDragData(e, { kind: "transition", type });
              }}
            >
              <TransitionTypeIcon type={type} />
              <span className="editor-sticker-shape-label">{TRANSITION_LABELS[type]}</span>
            </button>
          ))}
        </div>
        {!hasJoins ? (
          <p className="key-footnote" role="status">
            Belum ada sambungan. Potong bagian bingkai dulu.
          </p>
        ) : null}
        <button
          type="button"
          className="editor-btn"
          disabled={locked || !selectedTransition}
          onClick={() => {
            if (!selectedTransition || locked) return;
            dispatch({
              type: "applyTransitionToAll",
              transition: { ...selectedTransition },
            });
          }}
        >
          Pakai di semua sambungan
        </button>
      </section>
    </div>
  );
}
