import { useMemo, useRef, useState, type KeyboardEvent, type RefObject } from "react";
import type { FontOption } from "../../api/system";
import { usePreviewFonts } from "../../lib/usePreviewFonts";
import { PickerDialog } from "./AnimationPickerModal";
import { nextGridIndex } from "./gridNavigation";

/** Fallback column count when CSS layout has not resolved track count (e.g. jsdom). */
const DEFAULT_FONT_GRID_COLUMNS = 3;
/** Short static keyword previewed across every font tile. */
const FONT_SAMPLE_KEYWORD = "Fokus";
const DEFAULT_EMPTY_MESSAGE = "Tidak ada huruf tersedia.";

function resolveGridColumns(gridEl: HTMLElement): number {
  const tracks = window.getComputedStyle(gridEl).gridTemplateColumns.trim();
  if (!tracks || tracks === "none") return DEFAULT_FONT_GRID_COLUMNS;
  const count = tracks.split(/\s+/).filter(Boolean).length;
  return count > 0 ? count : DEFAULT_FONT_GRID_COLUMNS;
}

export interface FontPickerOption {
  value: string;
  label: string;
  previewFamily: string;
}

export interface FontPickerButtonProps {
  label: string;
  /** Dialog title when the field label alone is too terse. */
  title?: string;
  description: string;
  options: ReadonlyArray<FontPickerOption>;
  value: string;
  /** Displayed on the trigger when `value` is missing from `options`. */
  valueLabel?: string;
  disabled: boolean;
  ariaDescribedBy?: string;
  /** Renders non-empty options in active-word yellow so emphasis fonts stand out. */
  highlightPreview?: boolean;
  /** Shown inside the modal when `options` is empty (loading, error, or empty catalog). */
  emptyMessage?: string;
  emptyRole?: "status" | "alert";
  onPick: (value: string) => void;
}

/** Returns user-selectable (non-fallback) font families in catalog order. */
export function selectableFontFamilies(fonts: ReadonlyArray<FontOption> | undefined): string[] {
  if (!fonts) return [];
  return fonts.filter((font) => !font.fallback).map((font) => font.family);
}

interface FontPickerGridProps {
  label: string;
  options: ReadonlyArray<FontPickerOption>;
  value: string;
  highlightPreview: boolean;
  onPick: (value: string) => void;
  initialTileRef: RefObject<HTMLButtonElement | null>;
}

function FontPickerGrid({
  label,
  options,
  value,
  highlightPreview,
  emptyMessage,
  emptyRole,
  onPick,
  initialTileRef,
}: FontPickerGridProps & { emptyMessage: string; emptyRole: "status" | "alert" }) {
  const initialIndex = Math.max(
    0,
    options.findIndex((opt) => opt.value === value),
  );
  const [focusIndex, setFocusIndex] = useState(initialIndex);
  const tileRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const effectiveFocusIndex =
    options.length > 0 ? Math.max(0, Math.min(focusIndex, options.length - 1)) : 0;

  const handleKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (options.length === 0) return;
    const columns = resolveGridColumns(event.currentTarget);
    const next = nextGridIndex(effectiveFocusIndex, event.key, options.length, columns);
    if (next === null) return;
    event.preventDefault();
    setFocusIndex(next);
    tileRefs.current[next]?.focus();
  };

  if (options.length === 0) {
    return (
      <p className="font-picker-empty" role={emptyRole}>
        {emptyMessage}
      </p>
    );
  }

  return (
    <div
      className="anim-picker-grid"
      role="radiogroup"
      aria-label={label}
      onKeyDown={handleKeyDown}
    >
      {options.map((opt, index) => {
        const isHighlight = highlightPreview && opt.value !== "";
        return (
          <button
            key={opt.value}
            ref={(el) => {
              tileRefs.current[index] = el;
              if (index === initialIndex) initialTileRef.current = el;
            }}
            type="button"
            role="radio"
            aria-checked={opt.value === value}
            tabIndex={index === effectiveFocusIndex ? 0 : -1}
            className="anim-picker-tile"
            onFocus={() => setFocusIndex(index)}
            onClick={() => onPick(opt.value)}
          >
            <div className="font-picker-sample" aria-hidden="true">
              <span
                className={`font-picker-keyword${isHighlight ? " is-highlight" : ""}`}
                style={{ fontFamily: opt.previewFamily }}
              >
                {FONT_SAMPLE_KEYWORD}
              </span>
            </div>
            <span className="anim-picker-name">{opt.label}</span>
          </button>
        );
      })}
    </div>
  );
}

/** Trigger button + 3-column static font preview dialog matching `PickerDialog` styling. */
export function FontPickerButton({
  label,
  title = label,
  description,
  options,
  value,
  valueLabel,
  disabled,
  ariaDescribedBy,
  highlightPreview = false,
  emptyMessage = DEFAULT_EMPTY_MESSAGE,
  emptyRole = "status",
  onPick,
}: FontPickerButtonProps) {
  const [open, setOpen] = useState(false);
  const initialTileRef = useRef<HTMLButtonElement | null>(null);

  // Reset rather than hide so the dialog cannot pop back open when render locking ends.
  if (disabled && open) setOpen(false);

  const previewFamilies = useMemo(
    () => (open ? options.map((opt) => opt.previewFamily) : []),
    [open, options],
  );
  usePreviewFonts(previewFamilies);

  const activeLabel = options.find((opt) => opt.value === value)?.label ?? valueLabel ?? value;

  return (
    <div className="editor-field">
      <span>{label}</span>
      <button
        type="button"
        className="anim-picker-trigger"
        aria-haspopup="dialog"
        aria-label={`${label}: ${activeLabel}`}
        aria-describedby={ariaDescribedBy}
        disabled={disabled}
        onClick={() => setOpen(true)}
      >
        <span>{activeLabel}</span>
        <span className="anim-picker-trigger-action">Ganti</span>
      </button>
      <PickerDialog
        open={open}
        title={title}
        description={description}
        className="font-picker"
        onClose={() => setOpen(false)}
        initialFocusRef={initialTileRef}
      >
        <FontPickerGrid
          label={title}
          options={options}
          value={value}
          highlightPreview={highlightPreview}
          emptyMessage={emptyMessage}
          emptyRole={emptyRole}
          initialTileRef={initialTileRef}
          onPick={(picked) => {
            setOpen(false);
            if (picked !== value) onPick(picked);
          }}
        />
      </PickerDialog>
    </div>
  );
}
