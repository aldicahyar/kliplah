import { useEffect, useRef } from "react";
import {
  FILTER_RANGE,
  FILTER_STEP,
  type ColorValues,
  type FilterKey,
} from "../colorFilter";
import { IconMinus, IconPlus } from "../icons";

export interface ColorSlidersProps {
  values: ColorValues;
  disabled?: boolean;
  onDragStart?: () => void;
  onDragEnd?: () => void;
  onPreview: (next: ColorValues) => void;
  onCommit: () => void;
  onStep: (next: ColorValues) => void;
}

const DEBOUNCE_MS = 400;

const CHANNELS: ReadonlyArray<{
  key: FilterKey;
  label: string;
  lower: string;
}> = [
  { key: "brightness", label: "Kecerahan", lower: "kecerahan" },
  { key: "contrast", label: "Kontras", lower: "kontras" },
  { key: "saturation", label: "Saturasi", lower: "saturasi" },
  { key: "temperature", label: "Suhu", lower: "suhu" },
];

const KEYBOARD_COMMIT_KEYS = new Set([
  "ArrowLeft",
  "ArrowRight",
  "ArrowUp",
  "ArrowDown",
  "Home",
  "End",
  "PageUp",
  "PageDown",
]);

function clampChannel(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return Math.max(FILTER_RANGE[0], Math.min(FILTER_RANGE[1], Math.round(v)));
}

function trackFillBounds(value: number): { left: number; width: number } {
  if (value >= 0) {
    return { left: 50, width: Math.min(50, value / 2) };
  }
  const width = Math.min(50, Math.abs(value) / 2);
  return { left: 50 - width, width };
}

export function ColorSliders({
  values,
  disabled = false,
  onDragStart,
  onDragEnd,
  onPreview,
  onCommit,
  onStep,
}: ColorSlidersProps) {
  const draggingRef = useRef<FilterKey | null>(null);
  const dirtyRef = useRef(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const windowCleanupRef = useRef<(() => void) | null>(null);
  const commitRef = useRef(onCommit);
  commitRef.current = onCommit;
  const dragEndRef = useRef(onDragEnd);
  dragEndRef.current = onDragEnd;

  const clearDebounce = () => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  };

  const clearWindowDragListeners = () => {
    if (windowCleanupRef.current !== null) {
      windowCleanupRef.current();
      windowCleanupRef.current = null;
    }
  };

  const flushCommit = () => {
    clearDebounce();
    if (dirtyRef.current) {
      dirtyRef.current = false;
      commitRef.current();
    }
  };

  const endGesture = () => {
    clearWindowDragListeners();
    draggingRef.current = null;
    flushCommit();
    dragEndRef.current?.();
  };

  useEffect(() => {
    return () => {
      clearWindowDragListeners();
      clearDebounce();
      if (dirtyRef.current) {
        dirtyRef.current = false;
        commitRef.current();
      }
      dragEndRef.current?.();
    };
  }, []);

  return (
    <div className="editor-color-sliders">
      {CHANNELS.map((ch) => {
        const val = clampChannel(values[ch.key]);
        const { left, width } = trackFillBounds(val);
        const atMin = val <= FILTER_RANGE[0];
        const atMax = val >= FILTER_RANGE[1];
        const valText = val > 0 ? `+${val}` : String(val);

        const stepBy = (delta: number) => {
          if (disabled) return;
          endGesture();
          const nextVal = clampChannel(val + delta);
          if (nextVal === val) return;
          onStep({ ...values, [ch.key]: nextVal });
        };

        return (
          <div key={ch.key} className="editor-color-slider-row">
            <div className="editor-color-slider-head">
              <span className="editor-color-slider-label">{ch.label}</span>
              <span className="editor-color-slider-val tabular-nums">{valText}</span>
            </div>
            <div className="editor-color-slider-controls">
              <button
                type="button"
                className="editor-btn editor-icon-btn editor-color-step-btn"
                aria-label={`Kurangi ${ch.lower}`}
                title={`Kurangi ${ch.lower}`}
                disabled={disabled || atMin}
                onClick={() => stepBy(-FILTER_STEP)}
              >
                <IconMinus />
              </button>
              <div className="editor-color-slider-track">
                <span className="editor-color-slider-rail" aria-hidden="true" />
                <span
                  className="editor-color-slider-fill"
                  aria-hidden="true"
                  style={{ left: `${left}%`, width: `${width}%` }}
                />
                <input
                  type="range"
                  className="editor-color-slider-input"
                  min={FILTER_RANGE[0]}
                  max={FILTER_RANGE[1]}
                  step={1}
                  value={val}
                  disabled={disabled}
                  aria-label={ch.label}
                  aria-valuemin={FILTER_RANGE[0]}
                  aria-valuemax={FILTER_RANGE[1]}
                  aria-valuenow={val}
                  onPointerDown={(e) => {
                    if (disabled) return;
                    clearWindowDragListeners();
                    flushCommit();
                    draggingRef.current = ch.key;
                    dirtyRef.current = false;
                    try {
                      e.currentTarget.setPointerCapture?.(e.pointerId);
                    } catch {
                      // Synthetic jsdom events have no active pointer id
                    }
                    const endWindowDrag = () => {
                      endGesture();
                    };
                    window.addEventListener("pointerup", endWindowDrag);
                    window.addEventListener("pointercancel", endWindowDrag);
                    windowCleanupRef.current = () => {
                      window.removeEventListener("pointerup", endWindowDrag);
                      window.removeEventListener("pointercancel", endWindowDrag);
                    };
                    onDragStart?.();
                  }}
                  onChange={(e) => {
                    if (disabled) return;
                    const nextVal = clampChannel(Number(e.target.value));
                    const next = { ...values, [ch.key]: nextVal };
                    dirtyRef.current = true;
                    onPreview(next);
                    if (draggingRef.current !== ch.key) {
                      clearDebounce();
                      timerRef.current = setTimeout(() => {
                        timerRef.current = null;
                        if (dirtyRef.current) {
                          dirtyRef.current = false;
                          commitRef.current();
                        }
                      }, DEBOUNCE_MS);
                    }
                  }}
                  onPointerUp={() => {
                    endGesture();
                  }}
                  onPointerCancel={() => {
                    endGesture();
                  }}
                  onKeyUp={(e) => {
                    if (KEYBOARD_COMMIT_KEYS.has(e.key)) {
                      endGesture();
                    }
                  }}
                  onBlur={() => {
                    endGesture();
                  }}
                  onDoubleClick={() => {
                    if (disabled) return;
                    clearWindowDragListeners();
                    clearDebounce();
                    draggingRef.current = null;
                    if (val !== 0) {
                      dirtyRef.current = false;
                      onStep({ ...values, [ch.key]: 0 });
                    } else {
                      flushCommit();
                    }
                    dragEndRef.current?.();
                  }}
                />
              </div>
              <button
                type="button"
                className="editor-btn editor-icon-btn editor-color-step-btn"
                aria-label={`Tambah ${ch.lower}`}
                title={`Tambah ${ch.lower}`}
                disabled={disabled || atMax}
                onClick={() => stepBy(FILTER_STEP)}
              >
                <IconPlus />
              </button>
            </div>
          </div>
        );
      })}
    </div>
  );
}
