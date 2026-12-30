import { useId, useRef, useState, type KeyboardEvent, type RefObject } from "react";
import table from "../../../../shared/source_label.json";
import { formatClock } from "../../lib/subtitleEdit";
import { LABEL_WITHOUT_CARD } from "../bumper/bumperDoc";
import { PickerDialog } from "../picker/AnimationPickerModal";
import { nextGridIndex } from "../picker/gridNavigation";
import {
  isSourceLabelWindowHidden,
  sourceLabelWindow,
  type SourceLabelStyle,
  type SourceLabelTiming,
} from "../sourceLabel";
import { useReducedMotion } from "../useReducedMotion";

type PresetSourceLabelTiming = Exclude<SourceLabelTiming, "custom">;

interface TimingOption {
  id: PresetSourceLabelTiming;
  label: string;
  sub: string;
}

/** Must match the 3-column layout of `.anim-picker-grid` in animationPicker.css. */
const TIMING_GRID_COLUMNS = 3;
const DEFAULT_PREVIEW_LABEL = "Nama sumber";
const DIALOG_TITLE = "Kapan label sumber tampil";
const DIALOG_DESCRIPTION =
  "Pilih jendela tampil bawaan. Geser blok di lajur waktu untuk mengatur rentang sendiri.";
const HIDDEN_WINDOW_NOTE = "Di luar durasi klip — label disembunyikan.";

const TIMING_OPTIONS: ReadonlyArray<TimingOption> = [
  { id: "start", label: "Di awal klip", sub: `${table.start_window_s} detik pertama` },
  { id: "full", label: "Sepanjang klip", sub: "Dari awal sampai akhir" },
  { id: "end", label: "Di akhir klip", sub: `${table.end_window_s} detik terakhir` },
  { id: "outro", label: "Di kartu outro", sub: "Pindah dari klip ke kartu outro" },
];

const TIMING_LABELS: Record<PresetSourceLabelTiming, string> = {
  start: "Di awal klip",
  full: "Sepanjang klip",
  end: "Di akhir klip",
  outro: "Di kartu outro",
};

function formatClockShort(sec: number): string {
  const total = Number.isFinite(sec) ? Math.max(0, Math.round(sec)) : 0;
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}

/** Whole seconds, unless both ends would then read the same. */
function formatRange(start: number, end: number): string {
  const [from, to] = [formatClockShort(start), formatClockShort(end)];
  return from === to ? `${formatClock(start)} – ${formatClock(end)}` : `${from} – ${to}`;
}

interface TimingGridProps {
  value: SourceLabelTiming;
  previewText: string;
  onPick: (timing: PresetSourceLabelTiming) => void;
  initialTileRef: RefObject<HTMLButtonElement | null>;
}

/** Mounted only while the dialog is open so preview keyframes and focus state stay fresh. */
function TimingGrid({ value, previewText, onPick, initialTileRef }: TimingGridProps) {
  const reducedMotion = useReducedMotion();
  const initialIndex = Math.max(
    0,
    TIMING_OPTIONS.findIndex((opt) => opt.id === value),
  );
  const [focusIndex, setFocusIndex] = useState(initialIndex);
  const tileRefs = useRef<Array<HTMLButtonElement | null>>([]);

  const handleKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    const next = nextGridIndex(focusIndex, event.key, TIMING_OPTIONS.length, TIMING_GRID_COLUMNS);
    if (next === null) return;
    event.preventDefault();
    setFocusIndex(next);
    tileRefs.current[next]?.focus();
  };

  return (
    <div
      className={`anim-picker-grid source-timing-grid${reducedMotion ? " is-reduced-motion" : ""}`}
      role="radiogroup"
      aria-label={DIALOG_TITLE}
      onKeyDown={handleKeyDown}
    >
      {TIMING_OPTIONS.map((opt, index) => (
        <button
          key={opt.id}
          ref={(el) => {
            tileRefs.current[index] = el;
            if (index === initialIndex) initialTileRef.current = el;
          }}
          type="button"
          role="radio"
          aria-checked={value === opt.id}
          tabIndex={index === focusIndex ? 0 : -1}
          className="anim-picker-tile source-timing-tile"
          onFocus={() => setFocusIndex(index)}
          onClick={() => onPick(opt.id)}
        >
          {/* Bar widths use an illustrative 28% / 100% proportion so short windows stay legible on long clips. */}
          <div className={`source-timing-sample is-${opt.id}`} aria-hidden="true">
            <div className="source-timing-frame">
              <span className="source-timing-silhouette-head" />
              <span className="source-timing-silhouette-body" />
              <span className="source-timing-pill">{previewText}</span>
            </div>
            <div className="source-timing-track">
              <span className="source-timing-bar" />
              <span className="source-timing-playhead" />
            </div>
          </div>
          <span className="anim-picker-name source-timing-name">
            <span>{opt.label}</span>
            <span className="source-timing-sub">{opt.sub}</span>
          </span>
        </button>
      ))}
    </div>
  );
}

export interface SourceTimingPickerProps {
  style: Pick<SourceLabelStyle, "timing" | "start" | "end">;
  labelText: string;
  durationS: number;
  /** Whether the clip ends with a card that can carry the label. */
  hasOutroCard: boolean;
  locked: boolean;
  onPick: (timing: PresetSourceLabelTiming) => void;
}

/** Trigger button + 3-column mini-frame preview modal for built-in source label windows. */
export function SourceTimingPicker({
  style,
  labelText,
  durationS,
  hasOutroCard,
  locked,
  onPick,
}: SourceTimingPickerProps) {
  const [open, setOpen] = useState(false);
  const initialTileRef = useRef<HTMLButtonElement | null>(null);
  const noteId = useId();

  // Reset rather than hide so the dialog cannot pop back open when render locking ends.
  if (locked && open) setOpen(false);

  const isHiddenCustom = style.timing === "custom" && isSourceLabelWindowHidden(style, durationS);
  const cardNote = style.timing === "outro" && !hasOutroCard ? LABEL_WITHOUT_CARD : null;
  const note = isHiddenCustom ? HIDDEN_WINDOW_NOTE : cardNote;
  const win = sourceLabelWindow(style, durationS);
  // Keep raw saved bounds visible after trimming shorter than custom start instead of showing 00:08 – 00:08.
  const shownStart = isHiddenCustom ? (style.start ?? 0) : win.start;
  const shownEnd = isHiddenCustom ? (style.end ?? 0) : win.end;
  const customRange = formatRange(shownStart, shownEnd);
  const activeLabel =
    style.timing === "custom" ? `Kustom (${customRange})` : TIMING_LABELS[style.timing];
  const previewText = labelText.trim() || DEFAULT_PREVIEW_LABEL;
  const customBanner = `Saat ini memakai rentang Kustom (${customRange}). Klik salah satu pilihan di bawah untuk mengembalikan ke jendela bawaan.${
    isHiddenCustom ? ` ${HIDDEN_WINDOW_NOTE}` : ""
  }`;

  return (
    <div className="editor-field source-timing-field">
      <span>Kapan tampil</span>
      <button
        type="button"
        className="anim-picker-trigger"
        aria-haspopup="dialog"
        aria-label={`Kapan tampil: ${activeLabel}`}
        aria-describedby={note ? noteId : undefined}
        disabled={locked}
        onClick={() => setOpen(true)}
      >
        <span className="source-timing-trigger-value">{activeLabel}</span>
        <span className="anim-picker-trigger-action">Ganti</span>
      </button>
      {note ? (
        <p id={noteId} className="source-timing-note">
          {note}
        </p>
      ) : null}
      <PickerDialog
        open={open}
        title={DIALOG_TITLE}
        description={DIALOG_DESCRIPTION}
        className="source-timing-dialog"
        onClose={() => setOpen(false)}
        initialFocusRef={initialTileRef}
      >
        {style.timing === "custom" ? (
          <p className="source-timing-banner" role="status">
            {customBanner}
          </p>
        ) : null}
        <TimingGrid
          value={style.timing}
          previewText={previewText}
          initialTileRef={initialTileRef}
          onPick={(picked) => {
            setOpen(false);
            if (picked !== style.timing || style.start !== null || style.end !== null) {
              onPick(picked);
            }
          }}
        />
      </PickerDialog>
    </div>
  );
}
