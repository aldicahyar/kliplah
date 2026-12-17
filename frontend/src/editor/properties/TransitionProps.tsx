import { useEffect, useRef } from "react";
import type { LayoutSegment } from "../../lib/layoutEdit";
import { formatClock } from "../../lib/subtitleEdit";
import type { EditAction } from "../doc";
import { formatSecComma } from "../effectUi";
import type { Selection } from "../selection";
import {
  effectiveTransitions,
  isTransitionType,
  TABLE,
  TRANSITION_LABELS,
  TRANSITION_TYPES,
  type TransitionType,
  type ZoomEffect,
} from "../videoEffects";
import { GestureSliderInput } from "./SliderField";

export interface TransitionPropsView {
  index: number;
  segment: LayoutSegment;
  segments: ReadonlyArray<LayoutSegment>;
  effects: ReadonlyArray<ZoomEffect>;
  locked: boolean;
  dispatch: (a: EditAction) => void;
  preview: (a: EditAction) => void;
  commit: () => void;
  onSelect: (s: Selection) => void;
}

/**
 * Inspector panel for a selected transition marker on a segment join.
 */
export function TransitionProps({
  index,
  segment,
  segments,
  effects,
  locked,
  dispatch,
  preview,
  commit,
  onSelect,
}: TransitionPropsView) {
  const dragRef = useRef<{ index: number; type: TransitionType } | null>(null);

  useEffect(() => {
    const clearDrag = () => {
      dragRef.current = null;
    };
    window.addEventListener("pointerup", clearDrag);
    window.addEventListener("pointercancel", clearDrag);
    return () => {
      window.removeEventListener("pointerup", clearDrag);
      window.removeEventListener("pointercancel", clearDrag);
    };
  }, []);

  const tr = segment.transition;
  if (!tr) return null;

  const minDur = TABLE.transition.duration_min;
  const maxDur = TABLE.transition.duration_max;
  const durStep = TABLE.transition.duration_step;

  const eff = effectiveTransitions(segments, effects).find((t) => t.index === index);
  const effDur = eff ? eff.h * 2 : tr.duration;
  const isShortened = effDur < tr.duration - 1e-4;

  return (
    <div className="editor-props-body">
      <h2 className="editor-lib-heading caps">Transisi</h2>

      <div className="editor-props-time-row">
        <span>Sambungan</span>
        <span className="tabular">{formatClock(segment.start)}</span>
      </div>

      <label className="editor-field">
        <span>Jenis</span>
        <select
          value={tr.type}
          disabled={locked}
          onChange={(e) => {
            if (!isTransitionType(e.target.value)) return;
            dispatch({
              type: "setTransition",
              index,
              transition: { type: e.target.value, duration: tr.duration },
            });
          }}
        >
          {TRANSITION_TYPES.map((t) => (
            <option key={t} value={t}>
              {TRANSITION_LABELS[t]}
            </option>
          ))}
        </select>
      </label>

      <label className="editor-field">
        <span>Durasi</span>
        <div
          className="editor-slider-with-num"
          onPointerDownCapture={() => {
            if (!locked) dragRef.current = { index, type: tr.type };
          }}
        >
          <GestureSliderInput
            aria-label="Durasi"
            min={minDur}
            max={maxDur}
            step={durStep}
            value={tr.duration}
            disabled={locked}
            onPreviewValue={(val) => {
              const target = dragRef.current ?? { index, type: tr.type };
              preview({
                type: "setTransition",
                index: target.index,
                transition: { type: target.type, duration: val },
              });
            }}
            onCommit={() => {
              dragRef.current = null;
              commit();
            }}
          />
          <span className="tabular">{`${formatSecComma(tr.duration)} dtk`}</span>
        </div>
      </label>

      {isShortened ? (
        <p className="key-footnote" role="status">
          {`Dipendekkan menjadi ${formatSecComma(effDur)} dtk karena bagian terlalu pendek`}
        </p>
      ) : null}

      <button
        type="button"
        className="editor-btn"
        disabled={locked}
        onClick={() =>
          dispatch({
            type: "applyTransitionToAll",
            transition: { type: tr.type, duration: tr.duration },
          })
        }
      >
        Pakai di semua sambungan
      </button>

      <button
        type="button"
        className="editor-btn"
        disabled={locked}
        onClick={() => {
          dispatch({ type: "setTransition", index, transition: null });
          onSelect(null);
        }}
      >
        Hapus
      </button>
    </div>
  );
}
