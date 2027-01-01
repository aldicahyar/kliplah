import { useEffect, useId, useMemo, useRef, useState } from "react";
import type { ClipPiece } from "../../api/clips";
import { useFrameAt } from "../../api/cover";
import type { LayoutSegment } from "../../lib/layoutEdit";
import { shownPeople, type SplitPerson } from "../../lib/peopleSplit";
import type { TimeRange } from "../../lib/splitApply";
import type { OutputCanvas } from "../canvas";
import { SplitWorkspace } from "./SplitWorkspace";
import { useShotSearch } from "./useShotSearch";

/** Mounted only while open; give it a new `key` for every opening, so that no late answer reaches the next one. */
export interface SplitPickerProps {
  clipId: string;
  pieces: ClipPiece[];
  segment: LayoutSegment;
  segments: LayoutSegment[];
  /** The moment of the clip whose picture is shown, inside the part. */
  at: number;
  outputCanvas: OutputCanvas;
  onApply: (people: SplitPerson[], ranges: TimeRange[]) => void;
  onClose: () => void;
}

/** Window to pick two or three people on the source picture, and where in the clip to show them. */
export function SplitPicker({
  clipId,
  pieces,
  segment,
  segments,
  at,
  outputCanvas,
  onApply,
  onClose,
}: SplitPickerProps) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const closeRef = useRef<HTMLButtonElement | null>(null);
  const pressedOutsideRef = useRef(false);
  const titleId = useId();
  const { mutate: loadFrame, data: frame, isError } = useFrameAt(clipId);
  const [isPictureBroken, setPictureBroken] = useState(false);
  const search = useShotSearch(clipId, pieces);
  const part = useMemo(() => ({ start: segment.start, end: segment.end }), [segment.start, segment.end]);
  const initial = useMemo(() => shownPeople(segment.layout, segment.params), [segment.layout, segment.params]);
  const order = outputCanvas.width > outputCanvas.height ? "kiri ke kanan" : "atas ke bawah";

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return undefined;
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (!dialog.open) dialog.showModal();
    closeRef.current?.focus();
    return () => {
      dialog.close();
      previousFocus?.focus();
    };
  }, []);

  useEffect(() => loadFrame(at), [at, loadFrame]);

  const retryPicture = () => {
    setPictureBroken(false);
    loadFrame(at);
  };

  const renderContent = () => {
    if (isError || isPictureBroken) {
      return (
        <div className="split-wait">
          <p role="alert" className="editor-field-error">Gambar tidak bisa disiapkan.</p>
          <button type="button" className="editor-btn" onClick={retryPicture}>Coba lagi</button>
        </div>
      );
    }
    if (!frame) return <p role="status" className="split-wait key-footnote">Menyiapkan gambar...</p>;
    return (
      <SplitWorkspace
        key={frame.source_url}
        clipId={clipId}
        frame={frame}
        part={part}
        segments={segments}
        at={at}
        initial={initial}
        outputCanvas={outputCanvas}
        search={search}
        onApply={onApply}
        onClose={onClose}
        onPictureError={() => setPictureBroken(true)}
      />
    );
  };

  return (
    <dialog
      ref={dialogRef}
      className="split-dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onKeyDown={(event) => {
        // The editor's own shortcuts listen on the window.
        event.stopPropagation();
        if (event.key === "Escape") {
          event.preventDefault();
          onClose();
        }
      }}
      onMouseDown={(event) => {
        pressedOutsideRef.current = event.target === dialogRef.current;
      }}
      onClick={(event) => {
        if (event.target === dialogRef.current && pressedOutsideRef.current) onClose();
      }}
    >
      <div className="split-shell">
        <header className="split-head">
          <div>
            <h2 id={titleId}>Bagi layar</h2>
            <p className="key-footnote">{`Klik 2 atau 3 orang. Urutan klik = ${order}.`}</p>
          </div>
          <button ref={closeRef} type="button" className="editor-btn" aria-label="Tutup" onClick={onClose}>
            &times;
          </button>
        </header>
        {renderContent()}
      </div>
    </dialog>
  );
}
