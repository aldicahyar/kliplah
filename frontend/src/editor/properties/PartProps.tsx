import { useEffect, useRef, useState } from "react";
import { effectiveFocusY, panRoom, type SourceSize } from "../../lib/framing";
import {
  availableLayouts,
  LAYOUT_LABELS,
  LAYOUT_PARAM_RANGES,
  type Layout,
  type LayoutSegment,
} from "../../lib/layoutEdit";
import { formatClock } from "../../lib/subtitleEdit";
import { DEFAULT_CANVAS, type OutputCanvas } from "../canvas";
import { NEUTRAL, type ColorValues } from "../colorFilter";
import type { EditAction } from "../doc";
import { ColorSliders } from "./ColorSliders";
import { SplitPeopleProps } from "./SplitPeopleProps";

export interface PartPropsView {
  index: number;
  segment: LayoutSegment;
  clipColorFilter?: ColorValues;
  hasFacecam: boolean;
  locked: boolean;
  sourceSize?: SourceSize | null;
  outputCanvas?: OutputCanvas;
  dispatch: (a: EditAction) => void;
  preview: (a: EditAction) => void;
  commit: () => void;
  /** Opens the split window; absent while the clip cannot be changed. */
  onEditPeople?: () => void;
  /** Opens the person-name window; absent while the clip cannot be changed. */
  onEditNames?: () => void;
}

const DEBOUNCE_MS = 400;

const PARAM_LABELS: Record<string, string> = {
  x: "Posisi horizontal (X)",
  focus_y: "Posisi atas-bawah",
  zoom: "Zoom",
  y: "Posisi vertikal (Y)",
  scale: "Skala",
  split: "Batas facecam",
  game_x: "Posisi permainan (X)",
};

export function PartProps({
  index,
  segment,
  clipColorFilter = NEUTRAL,
  hasFacecam,
  locked,
  sourceSize = null,
  outputCanvas = DEFAULT_CANVAS,
  dispatch,
  preview,
  commit,
  onEditPeople,
  onEditNames,
}: PartPropsView) {
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const commitRef = useRef(commit);
  commitRef.current = commit;
  const dragColorIndexRef = useRef<number | null>(null);
  const dragValuesRef = useRef<ColorValues | null>(null);
  const [drafts, setDrafts] = useState<Record<string, string>>({});

  useEffect(() => {
    setDrafts({});
  }, [segment.layout]);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
        commitRef.current();
      }
    };
  }, []);

  const previewAndSaveSoon = (action: EditAction) => {
    if (locked) return;
    preview(action);
    if (timerRef.current !== null) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      commit();
    }, DEBOUNCE_MS);
  };

  const previewParam = (key: string, value: unknown) =>
    previewAndSaveSoon({ type: "setPartParam", index, key, value });

  const flushCommit = () => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
      commit();
    }
  };

  const editable = availableLayouts(hasFacecam);
  const currentInEditable = editable.includes(segment.layout as (typeof editable)[number]);
  const ranges = LAYOUT_PARAM_RANGES[segment.layout] ?? {};
  const isStack = segment.layout === "stack";
  const room =
    sourceSize !== null
      ? panRoom(segment.layout, segment.params ?? {}, sourceSize, outputCanvas)
      : null;

  return (
    <div className="editor-props-body">
      <h2 className="editor-lib-heading caps">{`Bagian bingkai #${index + 1}`}</h2>

      <label className="editor-field">
        <span>Tata letak bagian</span>
        <select
          value={segment.layout}
          disabled={locked || isStack}
          onChange={(e) =>
            dispatch({ type: "setPartLayout", index, layout: e.target.value as Layout })
          }
        >
          {!currentInEditable ? (
            <option value={segment.layout} disabled>
              {LAYOUT_LABELS[segment.layout] ?? segment.layout}
            </option>
          ) : null}
          {editable.map((layout) => (
            <option key={layout} value={layout}>
              {LAYOUT_LABELS[layout]}
            </option>
          ))}
        </select>
      </label>

      {segment.layout === "people_split" ? (
        <SplitPeopleProps
          index={index}
          segment={segment}
          locked={locked}
          dispatch={dispatch}
          onPreview={previewAndSaveSoon}
          onFlush={flushCommit}
          onEditPeople={onEditPeople}
          onEditNames={onEditNames}
        />
      ) : onEditNames ? (
        <button type="button" className="editor-btn" disabled={locked} onClick={onEditNames}>
          Nama orang
        </button>
      ) : null}

      {Object.entries(ranges).map(([key, spec]) => {
        const rawVal = segment.params?.[key];
        const val =
          typeof rawVal === "number"
            ? rawVal
            : key === "focus_y" && sourceSize !== null
              ? Math.round(effectiveFocusY(segment.params ?? {}, sourceSize, outputCanvas) * 1000) /
                1000
              : spec.default;
        const hasNoRoom =
          room !== null &&
          ((key === "x" && !room.x) || ((key === "y" || key === "focus_y") && !room.y));
        const displayVal = drafts[key] ?? String(val);
        return (
          <label key={key} className="editor-field">
            <span>{PARAM_LABELS[key] ?? key}</span>
            <input
              type="number"
              min={spec.min}
              max={spec.max}
              step={0.05}
              value={displayVal}
              disabled={locked || hasNoRoom}
              onChange={(e) => {
                const raw = e.target.value;
                setDrafts((prev) => ({ ...prev, [key]: raw }));
                if (raw.trim() === "") return;
                const num = Number(raw);
                if (Number.isFinite(num)) {
                  previewParam(key, num);
                }
              }}
              onBlur={() => {
                setDrafts((prev) => {
                  if (!Object.prototype.hasOwnProperty.call(prev, key)) return prev;
                  const next = { ...prev };
                  delete next[key];
                  return next;
                });
                flushCommit();
              }}
            />
          </label>
        );
      })}

      <div className="editor-props-time-row">
        <span>{`Awal: ${formatClock(segment.start)}`}</span>
        <span>{`Akhir: ${formatClock(segment.end)}`}</span>
      </div>

      <hr className="editor-rule" />

      <label className="editor-field">
        <span>Warna</span>
        <select
          aria-label="Warna"
          value={segment.color ? segment.color.mode : "inherit"}
          disabled={locked}
          onChange={(e) => {
            const nextMode = e.target.value;
            if (nextMode === "inherit") {
              dispatch({ type: "setPartColor", index, color: null });
              return;
            }
            if (nextMode === "none") {
              dispatch({ type: "setPartColor", index, color: { mode: "none" } });
              return;
            }
            dispatch({
              type: "setPartColor",
              index,
              color: {
                mode: "custom",
                brightness: clipColorFilter.brightness,
                contrast: clipColorFilter.contrast,
                saturation: clipColorFilter.saturation,
                temperature: clipColorFilter.temperature,
              },
            });
          }}
        >
          <option value="inherit">Ikuti klip</option>
          <option value="none">Tanpa filter</option>
          <option value="custom">Sendiri</option>
        </select>
      </label>

      {segment.color?.mode === "custom" ? (
        <ColorSliders
          values={
            dragValuesRef.current ?? {
              brightness: segment.color.brightness,
              contrast: segment.color.contrast,
              saturation: segment.color.saturation,
              temperature: segment.color.temperature,
            }
          }
          disabled={locked}
          onDragStart={() => {
            dragColorIndexRef.current = index;
            if (segment.color?.mode === "custom") {
              dragValuesRef.current = {
                brightness: segment.color.brightness,
                contrast: segment.color.contrast,
                saturation: segment.color.saturation,
                temperature: segment.color.temperature,
              };
            }
          }}
          onDragEnd={() => {
            dragColorIndexRef.current = null;
            dragValuesRef.current = null;
          }}
          onPreview={(next) => {
            if (dragColorIndexRef.current !== null) {
              dragValuesRef.current = next;
            }
            preview({
              type: "setPartColor",
              index: dragColorIndexRef.current ?? index,
              color: { mode: "custom", ...next },
            });
          }}
          onCommit={() => {
            dragColorIndexRef.current = null;
            dragValuesRef.current = null;
            commit();
          }}
          onStep={(next) => {
            dragColorIndexRef.current = null;
            dragValuesRef.current = null;
            dispatch({ type: "setPartColor", index, color: { mode: "custom", ...next } });
          }}
        />
      ) : null}

      <button
        type="button"
        className="editor-btn"
        disabled={locked || !segment.color}
        onClick={() => dispatch({ type: "applyPartColorToClip", index })}
      >
        Pakai untuk seluruh klip
      </button>
    </div>
  );
}
