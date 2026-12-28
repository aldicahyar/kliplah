import {
  useEffect,
  useId,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { useReducedMotion } from "../useReducedMotion";
import { loopTime } from "./animationSample";
import { nextGridIndex } from "./gridNavigation";
import { useSampleClock } from "./useSampleClock";

/** Must match the column count in animationPicker.css. */
const GRID_COLUMNS = 3;

export interface PickerOption<V extends string> {
  value: V;
  label: string;
}

/** `timeS` is null under reduced motion: the sample then draws its own still frame. */
export type RenderSample<V extends string> = (value: V, timeS: number | null) => ReactNode;

export interface PickerDialogProps {
  open: boolean;
  title: string;
  description: string;
  onClose: () => void;
  initialFocusRef?: RefObject<HTMLElement | null>;
  className?: string;
  children: ReactNode;
}

/** Shared native `<dialog>` frame with Escape, backdrop click guard, and focus restoration. */
export function PickerDialog({
  open,
  title,
  description,
  onClose,
  initialFocusRef,
  className,
  children,
}: PickerDialogProps) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const pressedOutsideRef = useRef(false);
  const closingFromEffectRef = useRef(false);
  const titleId = useId();
  const descriptionId = useId();

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      closingFromEffectRef.current = false;
      previousFocusRef.current =
        document.activeElement instanceof HTMLElement ? document.activeElement : null;
      dialog.showModal();
      initialFocusRef?.current?.focus();
    } else if (!open && dialog.open) {
      closingFromEffectRef.current = true;
      dialog.close();
      previousFocusRef.current?.focus();
      previousFocusRef.current = null;
    }
  }, [open, initialFocusRef]);

  return (
    <dialog
      ref={dialogRef}
      className={className ? `anim-picker ${className}` : "anim-picker"}
      aria-labelledby={titleId}
      aria-describedby={descriptionId}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      // Browsers may close a dialog without a cancel event; ignore programmatic close() events and still-open races.
      onClose={() => {
        if (closingFromEffectRef.current) {
          closingFromEffectRef.current = false;
          return;
        }
        if (dialogRef.current?.open) return;
        onClose();
      }}
      // Escape closes the dialog before window listeners run, so they could not tell it was open.
      onKeyDown={(event) => event.stopPropagation()}
      // A press that starts on a tile and ends outside also clicks the dialog; it is not a dismissal.
      onMouseDown={(event) => {
        pressedOutsideRef.current = event.target === dialogRef.current;
      }}
      onClick={(event) => {
        if (event.target === dialogRef.current && pressedOutsideRef.current) onClose();
      }}
    >
      {open ? (
        <div className="anim-picker-inner">
          <div className="anim-picker-head">
            <h2 id={titleId} className="anim-picker-title">
              {title}
            </h2>
            <button type="button" className="editor-btn anim-picker-close" onClick={onClose}>
              Tutup (Esc)
            </button>
          </div>
          <p id={descriptionId} className="anim-picker-description">
            {description}
          </p>
          {children}
        </div>
      ) : null}
    </dialog>
  );
}

interface PickerGridProps<V extends string> {
  label: string;
  options: ReadonlyArray<PickerOption<V>>;
  value: V;
  renderSample: RenderSample<V>;
  onPick: (value: V) => void;
  initialTileRef: RefObject<HTMLButtonElement | null>;
}

export interface AnimationPickerModalProps<V extends string>
  extends Omit<PickerGridProps<V>, "initialTileRef" | "label"> {
  open: boolean;
  title: string;
  description: string;
  onClose: () => void;
}

/** Mounted only while the modal is open, so the clock never runs behind a closed one. */
function PickerGrid<V extends string>({
  label,
  options,
  value,
  renderSample,
  onPick,
  initialTileRef,
}: PickerGridProps<V>) {
  const reducedMotion = useReducedMotion();
  const elapsedS = useSampleClock(!reducedMotion);
  const timeS = reducedMotion ? null : loopTime(elapsedS);
  const initialIndex = Math.max(0, options.findIndex((opt) => opt.value === value));
  const [focusIndex, setFocusIndex] = useState(initialIndex);
  const tileRefs = useRef<Array<HTMLButtonElement | null>>([]);

  const handleKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    const next = nextGridIndex(focusIndex, event.key, options.length, GRID_COLUMNS);
    if (next === null) return;
    event.preventDefault();
    setFocusIndex(next);
    tileRefs.current[next]?.focus();
  };

  return (
    <div
      className="anim-picker-grid"
      role="radiogroup"
      aria-label={label}
      onKeyDown={handleKeyDown}
    >
      {options.map((opt, index) => (
        <button
          key={opt.value}
          ref={(el) => {
            tileRefs.current[index] = el;
            if (index === initialIndex) initialTileRef.current = el;
          }}
          type="button"
          role="radio"
          aria-checked={opt.value === value}
          tabIndex={index === focusIndex ? 0 : -1}
          className="anim-picker-tile"
          onFocus={() => setFocusIndex(index)}
          onClick={() => onPick(opt.value)}
        >
          {/* inert: stage elements drawn here carry their own tab stops and labels. */}
          <div className="anim-picker-sample" aria-hidden="true" inert>
            {renderSample(opt.value, timeS)}
          </div>
          <span className="anim-picker-name">{opt.label}</span>
        </button>
      ))}
    </div>
  );
}

/** Gallery of moving samples on a native `<dialog>`; stays in the editor tree to keep its theme. */
export function AnimationPickerModal<V extends string>({
  open,
  title,
  description,
  onClose,
  ...grid
}: AnimationPickerModalProps<V>) {
  const initialTileRef = useRef<HTMLButtonElement | null>(null);

  return (
    <PickerDialog
      open={open}
      title={title}
      description={description}
      onClose={onClose}
      initialFocusRef={initialTileRef}
    >
      <PickerGrid label={title} initialTileRef={initialTileRef} {...grid} />
    </PickerDialog>
  );
}
