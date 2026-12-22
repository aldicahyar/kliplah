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
  hasZoomPan,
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
  const panOn = hasZoomPan(zoom);
  const [xText, setXText] = useState(() => formatCoordComma(zoom.x));
  const [yText, setYText] = useState(() => formatCoordComma(zoom.y));
  const [endXText, setEndXText] = useState(() => formatCoordComma(zoom.end_x ?? zoom.x));
  const [endYText, setEndYText] = useState(() => formatCoordComma(zoom.end_y ?? zoom.y));

  useEffect(() => {
    setXText(formatCoordComma(zoom.x));
  }, [zoom.id, zoom.x]);

  useEffect(() => {
    setYText(formatCoordComma(zoom.y));
  }, [zoom.id, zoom.y]);

  useEffect(() => {
    setEndXText(formatCoordComma(zoom.end_x ?? zoom.x));
  }, [zoom.id, zoom.end_x, zoom.x]);

  useEffect(() => {
    setEndYText(formatCoordComma(zoom.end_y ?? zoom.y));
  }, [zoom.id, zoom.end_y, zoom.y]);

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

  type CoordAxis = "x" | "y" | "end_x" | "end_y";

  const axisCurrent = (axis: CoordAxis): number => {
    if (axis === "x") return zoom.x;
    if (axis === "y") return zoom.y;
    if (axis === "end_x") return zoom.end_x ?? zoom.x;
    return zoom.end_y ?? zoom.y;
  };

  const setAxisText = (axis: CoordAxis, val: string) => {
    if (axis === "x") setXText(val);
    else if (axis === "y") setYText(val);
    else if (axis === "end_x") setEndXText(val);
    else setEndYText(val);
  };

  const commitCoord = (axis: CoordAxis, raw: string) => {
    const parsed = parseCoordComma(raw);
    const current = axisCurrent(axis);
    if (parsed === null) {
      setAxisText(axis, formatCoordComma(current));
      return;
    }
    setAxisText(axis, formatCoordComma(parsed));
    if (Math.abs(parsed - current) > COORD_EQUAL_EPS) {
      dispatch({ type: "updateZoom", id: zoom.id, patch: { [axis]: parsed } });
    }
  };

  const handleCoordKey = (axis: CoordAxis, e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") {
      e.preventDefault();
      commitCoord(axis, e.currentTarget.value);
      return;
    }
    if (e.key === "ArrowUp" || e.key === "ArrowDown") {
      e.preventDefault();
      const current = axisCurrent(axis);
      const base = parseCoordComma(e.currentTarget.value) ?? current;
      const delta = (e.key === "ArrowUp" ? 1 : -1) * (e.shiftKey ? COORD_SHIFT_STEP : COORD_STEP);
      const next = roundCoord(base + delta);
      setAxisText(axis, formatCoordComma(next));
      if (Math.abs(next - current) > COORD_EQUAL_EPS) {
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

      <label className="editor-checkbox-row">
        <input
          type="checkbox"
          checked={panOn}
          disabled={locked}
          onChange={(e) =>
            dispatch({ type: "setZoomPan", id: zoom.id, on: e.target.checked })
          }
        />
        <span>Geser pusat</span>
      </label>

      <div className="editor-field">
        <span>{panOn ? "Pusat awal" : "Pusat"}</span>
        <div className="editor-props-row-2 editor-props-center-inputs">
          <label className="editor-props-center-field">
            <span>x</span>
            <input
              type="text"
              inputMode="decimal"
              className="editor-input tabular"
              aria-label={panOn ? "Pusat awal x" : "x"}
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
              aria-label={panOn ? "Pusat awal y" : "y"}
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
        {panOn ? (
          <>
            <span>Pusat akhir</span>
            <div className="editor-props-row-2 editor-props-center-inputs">
              <label className="editor-props-center-field">
                <span>x</span>
                <input
                  type="text"
                  inputMode="decimal"
                  className="editor-input tabular"
                  aria-label="Pusat akhir x"
                  data-min="0"
                  data-max="1"
                  data-step={String(COORD_STEP)}
                  value={endXText}
                  disabled={locked}
                  onChange={(e) => setEndXText(e.target.value)}
                  onBlur={(e) => commitCoord("end_x", e.currentTarget.value)}
                  onKeyDown={(e) => handleCoordKey("end_x", e)}
                />
              </label>
              <label className="editor-props-center-field">
                <span>y</span>
                <input
                  type="text"
                  inputMode="decimal"
                  className="editor-input tabular"
                  aria-label="Pusat akhir y"
                  data-min="0"
                  data-max="1"
                  data-step={String(COORD_STEP)}
                  value={endYText}
                  disabled={locked}
                  onChange={(e) => setEndYText(e.target.value)}
                  onBlur={(e) => commitCoord("end_y", e.currentTarget.value)}
                  onKeyDown={(e) => handleCoordKey("end_y", e)}
                />
              </label>
            </div>
          </>
        ) : null}
        <button
          type="button"
          className="editor-btn"
          disabled={
            locked ||
            (Math.abs(zoom.x - 0.5) < CENTER_EQUAL_EPS &&
              Math.abs(zoom.y - 0.5) < CENTER_EQUAL_EPS &&
              (!panOn ||
                (Math.abs((zoom.end_x ?? 0.5) - 0.5) < CENTER_EQUAL_EPS &&
                  Math.abs((zoom.end_y ?? 0.5) - 0.5) < CENTER_EQUAL_EPS)))
          }
          onClick={() =>
            dispatch({
              type: "updateZoom",
              id: zoom.id,
              patch: panOn ? { x: 0.5, y: 0.5, end_x: 0.5, end_y: 0.5 } : { x: 0.5, y: 0.5 },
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
