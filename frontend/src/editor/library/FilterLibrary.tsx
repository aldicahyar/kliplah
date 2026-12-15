import { useCallback, useEffect, useId, useMemo, useRef } from "react";
import {
  colorMatrix,
  isNeutral,
  matchPreset,
  NEUTRAL,
  PRESETS,
  readClipFilter,
  resolveFilter,
  type ColorPreset,
  type ColorValues,
} from "../colorFilter";
import type { EditAction, EditDoc } from "../doc";
import { ColorSliders } from "../properties/ColorSliders";
import type { Selection } from "../selection";

export interface FilterLibraryProps {
  doc: EditDoc;
  selection: Selection;
  locked: boolean;
  playerTime: number;
  playerPlaying?: boolean;
  projectStyle?: Record<string, unknown>;
  getFrameSource?: () => HTMLVideoElement | null;
  onShowOriginal: (active: boolean) => void;
  dispatch: (action: EditAction) => void;
  preview: (action: EditAction) => void;
  commit: () => void;
}

type FilterTarget = { kind: "clip" } | { kind: "part"; index: number };

const THUMB_W = 96;
const THUMB_H = 54;

function resolveTarget(selection: Selection, doc: EditDoc): FilterTarget {
  if (selection?.kind === "part" && doc.layout_segments[selection.index]) {
    return { kind: "part", index: selection.index };
  }
  return { kind: "clip" };
}

function valuesForTarget(
  doc: EditDoc,
  target: FilterTarget,
  projectStyle?: Record<string, unknown>,
): ColorValues {
  const clipFilter = readClipFilter(doc.style, projectStyle);
  if (target.kind === "part") {
    const seg = doc.layout_segments[target.index];
    return resolveFilter(seg?.color, clipFilter) ?? { ...NEUTRAL };
  }
  return clipFilter;
}

function actionForColorValues(target: FilterTarget, next: ColorValues): EditAction {
  if (target.kind === "part") {
    return {
      type: "setPartColor",
      index: target.index,
      color: { mode: "custom", ...next },
    };
  }
  return { type: "setClipColor", values: next };
}

export function FilterLibrary({
  doc,
  selection,
  locked,
  playerTime,
  playerPlaying = false,
  projectStyle,
  getFrameSource,
  onShowOriginal,
  dispatch,
  preview,
  commit,
}: FilterLibraryProps) {
  const svgUid = useId().replace(/:/g, "");
  const currentTarget = resolveTarget(selection, doc);
  const dragTargetRef = useRef<FilterTarget | null>(null);
  const canvasRefs = useRef<Record<string, HTMLCanvasElement | null>>({});
  const initialCapturedRef = useRef(false);

  useEffect(() => {
    return () => {
      onShowOriginal(false);
    };
  }, [onShowOriginal]);

  useEffect(() => {
    if (locked) {
      onShowOriginal(false);
    }
  }, [locked, onShowOriginal]);

  const captureThumbs = useCallback(() => {
    const video = getFrameSource?.();
    if (!video || video.readyState < 2 || video.videoWidth <= 0 || video.videoHeight <= 0) {
      return;
    }
    const vw = video.videoWidth;
    const vh = video.videoHeight;
    const targetAspect = THUMB_W / THUMB_H;
    const srcAspect = vw / vh;
    let sx = 0;
    let sy = 0;
    let sw = vw;
    let sh = vh;
    if (srcAspect > targetAspect) {
      sw = Math.round(vh * targetAspect);
      sx = Math.round((vw - sw) / 2);
    } else if (srcAspect < targetAspect) {
      sh = Math.round(vw / targetAspect);
      sy = Math.round((vh - sh) / 2);
    }
    for (const preset of PRESETS) {
      const canvas = canvasRefs.current[preset.id];
      if (!canvas) continue;
      const ctx = canvas.getContext("2d");
      if (!ctx) continue;
      try {
        ctx.drawImage(video, sx, sy, sw, sh, 0, 0, THUMB_W, THUMB_H);
      } catch {
        // Guard non-canvas / mock environments
      }
    }
    initialCapturedRef.current = true;
  }, [getFrameSource]);

  useEffect(() => {
    if (playerPlaying) {
      if (!initialCapturedRef.current) captureThumbs();
      return;
    }
    captureThumbs();
    const video = getFrameSource?.();
    if (!video || typeof video.addEventListener !== "function") return;
    const onFrameReady = () => captureThumbs();
    video.addEventListener("seeked", onFrameReady);
    video.addEventListener("loadeddata", onFrameReady);
    return () => {
      video.removeEventListener("seeked", onFrameReady);
      video.removeEventListener("loadeddata", onFrameReady);
    };
  }, [captureThumbs, getFrameSource, playerPlaying, playerTime]);

  const activeTarget = dragTargetRef.current ?? currentTarget;
  const activeValues = valuesForTarget(doc, activeTarget, projectStyle);
  const matchedPresetId = useMemo(() => matchPreset(activeValues), [activeValues]);
  const matchedPreset = useMemo(
    () => (matchedPresetId ? PRESETS.find((p) => p.id === matchedPresetId) ?? null : null),
    [matchedPresetId],
  );
  const presetStatus = matchedPreset ? matchedPreset.label : "Kustom";

  const selectedSegment =
    currentTarget.kind === "part" ? doc.layout_segments[currentTarget.index] : undefined;

  const targetBanner =
    currentTarget.kind === "part"
      ? `Diterapkan ke: Bagian bingkai #${currentTarget.index + 1}`
      : "Diterapkan ke: Seluruh klip";

  const presetMatrices = useMemo(
    () =>
      PRESETS.map((preset) => ({
        id: preset.id,
        filterId: `${svgUid}-preset-${preset.id}`,
        matrix: isNeutral(preset.values) ? null : colorMatrix(preset.values).join(" "),
      })),
    [svgUid],
  );

  const handlePresetClick = (preset: ColorPreset) => {
    if (locked) return;
    dragTargetRef.current = null;
    if (currentTarget.kind === "part") {
      if (preset.id === "asli") {
        dispatch({ type: "setPartColor", index: currentTarget.index, color: { mode: "none" } });
        return;
      }
      dispatch({
        type: "setPartColor",
        index: currentTarget.index,
        color: { mode: "custom", ...preset.values },
      });
      return;
    }
    dispatch({ type: "setClipColor", values: preset.values });
  };

  return (
    <div className="editor-lib-section editor-filter-library">
      <svg className="editor-filter-svg-defs" width="0" height="0" aria-hidden="true">
        <defs>
          {presetMatrices.map((item) =>
            item.matrix ? (
              <filter key={item.id} id={item.filterId} colorInterpolationFilters="sRGB">
                <feColorMatrix type="matrix" values={item.matrix} />
              </filter>
            ) : null,
          )}
        </defs>
      </svg>

      <div className="editor-filter-target" aria-live="polite">
        {targetBanner}
      </div>

      <div className="editor-filter-preset-head">
        <h3 className="editor-lib-heading caps">Filter warna</h3>
        <span className="editor-filter-preset-status">{presetStatus}</span>
      </div>

      <div className="editor-filter-presets" role="group" aria-label="Preset filter warna">
        {PRESETS.map((preset) => {
          const isActive = matchedPresetId === preset.id;
          const neutral = isNeutral(preset.values);
          const filterId = `${svgUid}-preset-${preset.id}`;
          return (
            <button
              key={preset.id}
              type="button"
              className={`editor-filter-tile${isActive ? " is-active" : ""}`}
              aria-pressed={isActive}
              disabled={locked}
              onClick={() => handlePresetClick(preset)}
            >
              <canvas
                ref={(el) => {
                  canvasRefs.current[preset.id] = el;
                }}
                width={THUMB_W}
                height={THUMB_H}
                className="editor-filter-thumb"
                aria-hidden="true"
                style={neutral ? undefined : { filter: `url(#${filterId})` }}
              />
              <span className="editor-filter-tile-name">{preset.label}</span>
            </button>
          );
        })}
      </div>

      <ColorSliders
        values={activeValues}
        disabled={locked}
        onDragStart={() => {
          dragTargetRef.current = currentTarget;
        }}
        onDragEnd={() => {
          dragTargetRef.current = null;
        }}
        onPreview={(next) => {
          const target = dragTargetRef.current ?? currentTarget;
          preview(actionForColorValues(target, next));
        }}
        onCommit={() => {
          dragTargetRef.current = null;
          commit();
        }}
        onStep={(next) => {
          dragTargetRef.current = null;
          dispatch(actionForColorValues(currentTarget, next));
        }}
      />

      <div className="editor-lib-actions">
        <button
          type="button"
          className="editor-btn"
          disabled={locked}
          onPointerDown={() => {
            if (!locked) onShowOriginal(true);
          }}
          onPointerUp={() => onShowOriginal(false)}
          onPointerCancel={() => onShowOriginal(false)}
          onPointerLeave={() => onShowOriginal(false)}
          onKeyDown={(e) => {
            if (!locked && (e.key === " " || e.key === "Enter")) {
              e.preventDefault();
              e.stopPropagation();
              onShowOriginal(true);
            }
          }}
          onKeyUp={(e) => {
            if (e.key === " " || e.key === "Enter") {
              e.preventDefault();
              e.stopPropagation();
              onShowOriginal(false);
            }
          }}
          onBlur={() => onShowOriginal(false)}
        >
          Tahan: lihat asli
        </button>

        {currentTarget.kind === "part" ? (
          <button
            type="button"
            className="editor-btn"
            disabled={locked || !selectedSegment?.color}
            onClick={() =>
              dispatch({ type: "setPartColor", index: currentTarget.index, color: null })
            }
          >
            Ikuti klip
          </button>
        ) : (
          <button
            type="button"
            className="editor-btn"
            disabled={locked}
            onClick={() => dispatch({ type: "setClipColor", values: NEUTRAL })}
          >
            Hapus filter
          </button>
        )}
      </div>
    </div>
  );
}
