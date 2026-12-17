import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { formatClock } from "../../lib/subtitleEdit";
import { r3, type EditAction } from "../doc";
import {
  COORD_SHIFT_STEP,
  COORD_STEP,
  formatZoomScale,
  roundCoord,
} from "../effectUi";
import type { Selection } from "../selection";
import {
  isZoomMotion,
  TABLE,
  ZOOM_MOTION_LABELS,
  ZOOM_MOTIONS,
  type ZoomEffect,
} from "../videoEffects";
import { GestureSliderInput } from "./SliderField";

export interface ZoomPropsView {
  zoom: ZoomEffect;
  locked: boolean;
  dispatch: (a: EditAction) => void;
  preview: (a: EditAction) => void;
  commit: () => void;
  onSelect: (s: Selection) => void;
}

const TIME_STEP_S = 0.1;
const COORD_EQUAL_EPS = 1e-6;
const CENTER_EQUAL_EPS = 1e-4;

function formatCoordComma(val: number): string {
  return roundCoord(val).toFixed(2).replace(".", ",");
}

function parseCoordComma(raw: string): number | null {
  const normalized = raw.trim().replace(",", ".");
  if (!normalized) return null;
  const num = Number(normalized);
  if (!Number.isFinite(num) || num < 0 || num > 1) return null;
  return roundCoord(num);
}

/**
 * Inspector panel for a selected zoom block on the Efek lane.
 */
export function ZoomProps({
  zoom,
  locked,
  dispatch,
  preview,
  commit,
  onSelect,
}: ZoomPropsView) {
  const minScale = TABLE.zoom.scale_min;
  const maxScale = TABLE.zoom.scale_max;
  const scaleStep = TABLE.zoom.scale_step;

  const dragIdRef = useRef<string | null>(null);
  const [xText, setXText] = useState(() => formatCoordComma(zoom.x));
  const [yText, setYText] = useState(() => formatCoordComma(zoom.y));

  useEffect(() => {
    setXText(formatCoordComma(zoom.x));
  }, [zoom.id, zoom.x]);

  useEffect(() => {
    setYText(formatCoordComma(zoom.y));
  }, [zoom.id, zoom.y]);

  useEffect(() => {
    const clearDrag = () => {
      dragIdRef.current = null;
    };
    window.addEventListener("pointerup", clearDrag);
    window.addEventListener("pointercancel", clearDrag);
    return () => {
      window.removeEventListener("pointerup", clearDrag);
      window.removeEventListener("pointercancel", clearDrag);
    };
  }, []);

  const commitCoord = (axis: "x" | "y", raw: string) => {
    const parsed = parseCoordComma(raw);
    const current = axis === "x" ? zoom.x : zoom.y;
    if (parsed === null) {
      if (axis === "x") setXText(formatCoordComma(current));
      else setYText(formatCoordComma(current));
      return;
    }
    const formatted = formatCoordComma(parsed);
    if (axis === "x") setXText(formatted);
    else setYText(formatted);
    if (Math.abs(parsed - current) > COORD_EQUAL_EPS) {
      dispatch({ type: "updateZoom", id: zoom.id, patch: { [axis]: parsed } });
    }
  };

  const handleCoordKey = (axis: "x" | "y", e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") {
      e.preventDefault();
      commitCoord(axis, e.currentTarget.value);
      return;
    }
    if (e.key === "ArrowUp" || e.key === "ArrowDown") {
      e.preventDefault();
      const base = parseCoordComma(e.currentTarget.value) ?? (axis === "x" ? zoom.x : zoom.y);
      const delta = (e.key === "ArrowUp" ? 1 : -1) * (e.shiftKey ? COORD_SHIFT_STEP : COORD_STEP);
      const next = roundCoord(base + delta);
      const formatted = formatCoordComma(next);
      if (axis === "x") setXText(formatted);
      else setYText(formatted);
      if (Math.abs(next - (axis === "x" ? zoom.x : zoom.y)) > COORD_EQUAL_EPS) {
        dispatch({ type: "updateZoom", id: zoom.id, patch: { [axis]: next } });
      }
    }
  };

  return (
    <div className="editor-props-body">
      <h2 className="editor-lib-heading caps">Zoom</h2>

      <div className="editor-props-time-row">
        <span>Tampil</span>
        <span className="tabular">{`${formatClock(zoom.start)} – ${formatClock(zoom.end)}`}</span>
      </div>

      <div className="editor-props-time-row">
        <span>Awal</span>
        <div className="editor-props-nudges">
          <button
            type="button"
            className="editor-btn"
            aria-label="Kurangi awal 0,1 detik"
            disabled={locked}
            onClick={() =>
              dispatch({
                type: "setZoomTimes",
                id: zoom.id,
                start: r3(zoom.start - TIME_STEP_S),
                end: zoom.end,
              })
            }
          >
            -
          </button>
          <span className="tabular">{formatClock(zoom.start)}</span>
          <button
            type="button"
            className="editor-btn"
            aria-label="Tambah awal 0,1 detik"
            disabled={locked}
            onClick={() =>
              dispatch({
                type: "setZoomTimes",
                id: zoom.id,
                start: r3(zoom.start + TIME_STEP_S),
                end: zoom.end,
              })
            }
          >
            +
          </button>
        </div>
      </div>

      <div className="editor-props-time-row">
        <span>Akhir</span>
        <div className="editor-props-nudges">
          <button
            type="button"
            className="editor-btn"
            aria-label="Kurangi akhir 0,1 detik"
            disabled={locked}
            onClick={() =>
              dispatch({
                type: "setZoomTimes",
                id: zoom.id,
                start: zoom.start,
                end: r3(zoom.end - TIME_STEP_S),
              })
            }
          >
            -
          </button>
          <span className="tabular">{formatClock(zoom.end)}</span>
          <button
            type="button"
            className="editor-btn"
            aria-label="Tambah akhir 0,1 detik"
            disabled={locked}
            onClick={() =>
              dispatch({
                type: "setZoomTimes",
                id: zoom.id,
                start: zoom.start,
                end: r3(zoom.end + TIME_STEP_S),
              })
            }
          >
            +
          </button>
        </div>
      </div>

      <label className="editor-field">
        <span>Gerak</span>
        <select
          value={zoom.motion}
          disabled={locked}
          onChange={(e) => {
            if (!isZoomMotion(e.target.value)) return;
            dispatch({
              type: "updateZoom",
              id: zoom.id,
              patch: { motion: e.target.value },
            });
          }}
        >
          {ZOOM_MOTIONS.map((m) => (
            <option key={m} value={m}>
              {ZOOM_MOTION_LABELS[m]}
            </option>
          ))}
        </select>
      </label>

      <label className="editor-field">
        <span>Besar</span>
        <div
          className="editor-slider-with-num"
          onPointerDownCapture={() => {
            if (!locked) dragIdRef.current = zoom.id;
          }}
        >
          <GestureSliderInput
            aria-label="Besar"
            min={minScale}
            max={maxScale}
            step={scaleStep}
            value={zoom.scale}
            disabled={locked}
            onPreviewValue={(val) =>
              preview({
                type: "updateZoom",
                id: dragIdRef.current ?? zoom.id,
                patch: { scale: val },
              })
            }
            onCommit={() => {
              dragIdRef.current = null;
              commit();
            }}
          />
          <span className="tabular">{`${formatZoomScale(zoom.scale)}x`}</span>
        </div>
      </label>

      <div className="editor-field">
        <span>Pusat</span>
        <div className="editor-props-row-2 editor-props-center-inputs">
          <label className="editor-props-center-field">
            <span>x</span>
            <input
              type="text"
              inputMode="decimal"
              className="editor-input tabular"
              aria-label="x"
              data-min="0"
              data-max="1"
              data-step={String(COORD_STEP)}
              value={xText}
              disabled={locked}
              onChange={(e) => setXText(e.target.value)}
              onBlur={(e) => commitCoord("x", e.currentTarget.value)}
              onKeyDown={(e) => handleCoordKey("x", e)}
            />
          </label>
          <label className="editor-props-center-field">
            <span>y</span>
            <input
              type="text"
              inputMode="decimal"
              className="editor-input tabular"
              aria-label="y"
              data-min="0"
              data-max="1"
              data-step={String(COORD_STEP)}
              value={yText}
              disabled={locked}
              onChange={(e) => setYText(e.target.value)}
              onBlur={(e) => commitCoord("y", e.currentTarget.value)}
              onKeyDown={(e) => handleCoordKey("y", e)}
            />
          </label>
        </div>
        <button
          type="button"
          className="editor-btn"
          disabled={locked || (Math.abs(zoom.x - 0.5) < CENTER_EQUAL_EPS && Math.abs(zoom.y - 0.5) < CENTER_EQUAL_EPS)}
          onClick={() =>
            dispatch({
              type: "updateZoom",
              id: zoom.id,
              patch: { x: 0.5, y: 0.5 },
            })
          }
        >
          Kembali ke tengah
        </button>
      </div>

      <button
        type="button"
        className="editor-btn"
        disabled={locked}
        onClick={() => {
          dispatch({ type: "removeEffect", id: zoom.id });
          onSelect(null);
        }}
      >
        Hapus
      </button>
    </div>
  );
}
