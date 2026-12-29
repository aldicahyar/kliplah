import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import type { FontOption } from "../../api/system";
import type { ClipGroupMember } from "../../lib/clipGroups";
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
  clipId: string;
  members: ClipGroupMember[];
  onOpenClip: (clipId: string) => Promise<boolean>;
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

function tileBadge(isUsed: boolean, isCurrent: boolean): string | null {
  if (isUsed) return "Sudah ada";
  return isCurrent ? "Sekarang" : null;
}

/** Button + modal gallery to change or duplicate a clip into another output aspect ratio. */
export function AspectPicker({
  clipId,
  members,
  onOpenClip,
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
  const [openError, setOpenError] = useState<string | null>(null);
  const initialTileRef = useRef<HTMLButtonElement | null>(null);
  const tileRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const retriedRef = useRef(false);

  const existingByAspect = new Map<string, ClipGroupMember>();
  for (const member of members) {
    // Old data can hold a twin with this clip's own ratio; that tile must stay "Sekarang".
    const isOwn = member.id === clipId || member.aspect === doc.aspect;
    if (!isOwn && !existingByAspect.has(member.aspect)) {
      existingByAspect.set(member.aspect, member);
    }
  }
  const primaryId = members[0]?.id ?? clipId;
  const selectedUsed = existingByAspect.has(selected);
  const displayedError = error ?? openError;

  const openPicker = () => {
    const idx = Math.max(0, CANVASES.findIndex((c) => c.id === doc.aspect));
    setSelected(doc.aspect);
    setFocusIndex(idx);
    setFrameVideo(getFrameSource());
    setSnapshotTime(playerTime);
    setFrameTick(0);
    setOpenError(null);
    retriedRef.current = false;
    onClearError?.();
    setOpen(true);
  };

  const closePicker = () => {
    setOpenError(null);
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
    const activeIdx = tileRefs.current.findIndex((el) => el === event.target);
    const base = activeIdx >= 0 ? activeIdx : focusIndex;
    const next = nextGridIndex(base, event.key, CANVASES.length, GRID_COLUMNS);
    if (next === null) return;
    event.preventDefault();
    setFocusIndex(next);
    tileRefs.current[next]?.focus();
  };

  const handleApplyChange = () => {
    if (selected === doc.aspect || selectedUsed || locked || trimPending || duplicating) return;
    onChange(selected);
    closePicker();
  };

  const handleDuplicateClick = async () => {
    if (selected === doc.aspect || selectedUsed || duplicating || trimPending) return;
    const ok = await onDuplicate(selected);
    // The result arrives as a capsule with a button, which an open dialog would block.
    if (ok) closePicker();
  };

  const handleOpenExisting = async (targetId: string) => {
    setOpenError(null);
    onClearError?.();
    const ok = await onOpenClip(targetId);
    if (ok) {
      closePicker();
    } else {
      setOpenError("Perubahan belum tersimpan. Simpan dulu sebelum membuka versi lain.");
    }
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
        description="Pilih rasio, lalu ganti klip ini atau buat versinya."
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
            const existing = existingByAspect.get(canvas.id) ?? null;
            const isUsed = existing !== null;
            const isSelected = canvas.id === selected && !isUsed;
            const badge = tileBadge(isUsed, isCurrent);
            const openLabel = existing && existing.id === primaryId
              ? `Buka klip ${canvas.id}`
              : `Buka versi ${canvas.id}`;
            return (
              <div key={canvas.id} className="aspect-picker-cell">
                <button
                  ref={(el) => {
                    tileRefs.current[index] = el;
                    if (canvas.id === doc.aspect) initialTileRef.current = el;
                  }}
                  type="button"
                  role="radio"
                  aria-checked={isSelected}
                  aria-disabled={isUsed ? "true" : undefined}
                  tabIndex={index === focusIndex ? 0 : -1}
                  className="aspect-picker-tile"
                  onFocus={() => setFocusIndex(index)}
                  onKeyDown={(e) => { if (isUsed && (e.key === "Enter" || e.key === " ")) e.preventDefault(); }}
                  onClick={() => {
                    if (isUsed) return;
                    if (canvas.id !== selected) { setOpenError(null); onClearError?.(); }
                    setSelected(canvas.id);
                  }}
                >
                  <AspectTile outputCanvas={canvas} doc={doc} ctx={ctx} playerTime={snapshotTime}
                    effectiveStyle={effectiveStyle} fonts={fonts} frameVideo={frameVideo}
                    sourceSize={sourceSize} frameTick={frameTick} />
                  <div className="aspect-picker-meta">
                    <span className="aspect-picker-meta-top">
                      <span className="aspect-picker-id tabular">{canvas.id}</span>
                      {badge ? <span className="aspect-picker-current">{badge}</span> : null}
                    </span>
                    <span className="aspect-picker-note">{canvas.note}</span>
                  </div>
                </button>
                {existing ? (
                  <button type="button" className="link-act aspect-picker-open" aria-label={openLabel}
                    onClick={() => void handleOpenExisting(existing.id)}>
                    Buka
                  </button>
                ) : null}
              </div>
            );
          })}
        </div>

        {displayedError ? (
          <div className="aspect-picker-error" role="alert">
            {displayedError}
          </div>
        ) : null}

        <div className="aspect-picker-actions">
          <button
            type="button"
            className="editor-btn"
            disabled={selected === doc.aspect || selectedUsed || locked || trimPending || duplicating}
            onClick={handleApplyChange}
          >
            Ganti rasio klip ini
          </button>
          <button
            type="button"
            className="btn-signal"
            disabled={selected === doc.aspect || selectedUsed || duplicating || trimPending}
            onClick={() => void handleDuplicateClick()}
          >
            {duplicating ? "Menggandakan..." : "Gandakan ke rasio ini"}
          </button>
        </div>
      </PickerDialog>
    </>
  );
}
