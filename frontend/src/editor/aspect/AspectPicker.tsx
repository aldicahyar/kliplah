import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import type { FontOption } from "../../api/system";
import { CANVASES } from "../canvas";
import type { SourceSize } from "../../lib/framing";
import type { DocContext, EditDoc } from "../doc";
import { PickerDialog } from "../picker/AnimationPickerModal";
import { nextGridIndex } from "../picker/gridNavigation";
import { AspectTile } from "./AspectTile";
import "./aspect.css";

/** Must match the column count in aspect.css. */
const GRID_COLUMNS = 4;

export interface AspectPickerProps {
  doc: EditDoc;
  ctx?: DocContext;
  playerTime: number;
  effectiveStyle: Record<string, unknown>;
  fonts?: ReadonlyArray<FontOption>;
  getFrameSource: () => HTMLVideoElement | null;
  /** Original source size for framing; the frame video itself is a 480p proxy. */
  sourceSize?: SourceSize | null;
  locked: boolean;
  trimPending: boolean;
  onChange: (aspect: string) => void;
  onDuplicate: (aspect: string) => Promise<boolean>;
  duplicating: boolean;
  error: string | null;
  onClearError?: () => void;
}

/** Button + modal gallery to change or duplicate a clip into another output aspect ratio. */
export function AspectPicker({
  doc,
  ctx,
  playerTime,
  effectiveStyle,
  fonts,
  getFrameSource,
  sourceSize = null,
  locked,
  trimPending,
  onChange,
  onDuplicate,
  duplicating,
  error,
  onClearError,
}: AspectPickerProps) {
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState(doc.aspect);
  const [focusIndex, setFocusIndex] = useState(() =>
    Math.max(0, CANVASES.findIndex((c) => c.id === doc.aspect)),
  );
  const [frameVideo, setFrameVideo] = useState<HTMLVideoElement | null>(null);
  const [frameTick, setFrameTick] = useState(0);
  const [snapshotTime, setSnapshotTime] = useState(playerTime);
  const initialTileRef = useRef<HTMLButtonElement | null>(null);
  const tileRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const retriedRef = useRef(false);
  const sessionRef = useRef(0);

  const openPicker = () => {
    sessionRef.current += 1;
    const idx = Math.max(0, CANVASES.findIndex((c) => c.id === doc.aspect));
    setSelected(doc.aspect);
    setFocusIndex(idx);
    setFrameVideo(getFrameSource());
    setSnapshotTime(playerTime);
    setFrameTick(0);
    retriedRef.current = false;
    onClearError?.();
    setOpen(true);
  };

  const closePicker = () => {
    sessionRef.current += 1;
    onClearError?.();
    setOpen(false);
  };

  useEffect(() => {
    if (!open || !frameVideo || frameVideo.readyState >= 2 || retriedRef.current) return;
    const onReady = () => {
      if (retriedRef.current) return;
      retriedRef.current = true;
      frameVideo.removeEventListener("loadeddata", onReady);
      frameVideo.removeEventListener("seeked", onReady);
      setFrameTick((t) => t + 1);
    };
    frameVideo.addEventListener("loadeddata", onReady);
    frameVideo.addEventListener("seeked", onReady);
    return () => {
      frameVideo.removeEventListener("loadeddata", onReady);
      frameVideo.removeEventListener("seeked", onReady);
    };
  }, [open, frameVideo]);

  const handleKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    const next = nextGridIndex(focusIndex, event.key, CANVASES.length, GRID_COLUMNS);
    if (next === null) return;
    event.preventDefault();
    setFocusIndex(next);
    tileRefs.current[next]?.focus();
  };

  const handleApplyChange = () => {
    if (selected === doc.aspect || locked || trimPending || duplicating) return;
    onChange(selected);
    closePicker();
  };

  const handleDuplicateClick = async () => {
    if (duplicating || trimPending) return;
    const mySession = sessionRef.current;
    const ok = await onDuplicate(selected);
    if (ok && sessionRef.current === mySession) closePicker();
  };

  return (
    <>
      <button
        type="button"
        className="editor-btn"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={openPicker}
      >
        {`Rasio: ${doc.aspect}`}
      </button>

      <PickerDialog
        open={open}
        title="Rasio klip"
        description="Pilih rasio, lalu ganti klip ini atau buat salinannya."
        onClose={closePicker}
        initialFocusRef={initialTileRef}
        className="aspect-picker"
      >
        <div
          className="aspect-picker-grid"
          role="radiogroup"
          aria-label="Rasio klip"
          onKeyDown={handleKeyDown}
        >
          {CANVASES.map((canvas, index) => {
            const isCurrent = canvas.id === doc.aspect;
            const isSelected = canvas.id === selected;
            return (
              <button
                key={canvas.id}
                ref={(el) => {
                  tileRefs.current[index] = el;
                  if (canvas.id === doc.aspect) initialTileRef.current = el;
                }}
                type="button"
                role="radio"
                aria-checked={isSelected}
                tabIndex={index === focusIndex ? 0 : -1}
                className="aspect-picker-tile"
                onFocus={() => setFocusIndex(index)}
                onClick={() => {
                  if (canvas.id !== selected) onClearError?.();
                  setSelected(canvas.id);
                }}
              >
                <AspectTile
                  outputCanvas={canvas}
                  doc={doc}
                  ctx={ctx}
                  playerTime={snapshotTime}
                  effectiveStyle={effectiveStyle}
                  fonts={fonts}
                  frameVideo={frameVideo}
                  sourceSize={sourceSize}
                  frameTick={frameTick}
                />
                <div className="aspect-picker-meta">
                  <span className="aspect-picker-meta-top">
                    <span className="aspect-picker-id tabular">{canvas.id}</span>
                    {isCurrent ? <span className="aspect-picker-current">Sekarang</span> : null}
                  </span>
                  <span className="aspect-picker-note">{canvas.note}</span>
                </div>
              </button>
            );
          })}
        </div>

        {error ? (
          <div className="aspect-picker-error" role="alert">
            {error}
          </div>
        ) : null}

        <div className="aspect-picker-actions">
          <button
            type="button"
            className="editor-btn"
            disabled={selected === doc.aspect || locked || trimPending || duplicating}
            onClick={handleApplyChange}
          >
            Ganti rasio klip ini
          </button>
          <button
            type="button"
            className="btn-signal"
            disabled={duplicating || trimPending}
            onClick={() => void handleDuplicateClick()}
          >
            {duplicating ? "Menggandakan..." : "Gandakan ke rasio ini"}
          </button>
        </div>
      </PickerDialog>
    </>
  );
}
