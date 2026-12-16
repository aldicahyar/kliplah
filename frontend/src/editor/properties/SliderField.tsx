import { useEffect, useRef, type InputHTMLAttributes } from "react";

const DEBOUNCE_MS = 400;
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

export interface GestureSliderInputProps
  extends Omit<
    InputHTMLAttributes<HTMLInputElement>,
    "type" | "value" | "onChange" | "onPointerDown" | "onPointerUp" | "onPointerCancel" | "onKeyUp" | "onBlur"
  > {
  value: number;
  disabled?: boolean;
  onPreviewValue: (val: number) => void;
  onCommit: () => void;
}

/**
 * Range slider with pointer-gesture locking matching ColorSliders:
 * - While pointer is held (`draggingRef = true`), intermediate pauses NEVER trigger debounce commits.
 * - Commits exactly once on pointerup / pointercancel / blur.
 * - Keyboard arrows commit per key gesture via short debounce / keyup.
 */
export function GestureSliderInput({
  value,
  disabled = false,
  onPreviewValue,
  onCommit,
  ...rest
}: GestureSliderInputProps) {
  const draggingRef = useRef(false);
  const dirtyRef = useRef(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const windowCleanupRef = useRef<(() => void) | null>(null);
  const commitRef = useRef(onCommit);
  commitRef.current = onCommit;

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
    draggingRef.current = false;
    flushCommit();
  };

  useEffect(() => {
    return () => {
      clearWindowDragListeners();
      clearDebounce();
      if (dirtyRef.current) {
        dirtyRef.current = false;
        commitRef.current();
      }
    };
  }, []);

  return (
    <input
      {...rest}
      type="range"
      value={value}
      disabled={disabled}
      onPointerDown={(e) => {
        if (disabled) return;
        clearWindowDragListeners();
        flushCommit();
        draggingRef.current = true;
        dirtyRef.current = false;
        try {
          e.currentTarget.setPointerCapture?.(e.pointerId);
        } catch {
          // Synthetic jsdom events may have no active pointer id
        }
        const handleWindowEnd = () => endGesture();
        window.addEventListener("pointerup", handleWindowEnd);
        window.addEventListener("pointercancel", handleWindowEnd);
        windowCleanupRef.current = () => {
          window.removeEventListener("pointerup", handleWindowEnd);
          window.removeEventListener("pointercancel", handleWindowEnd);
        };
      }}
      onChange={(e) => {
        if (disabled) return;
        const nextVal = Number(e.target.value);
        if (!Number.isFinite(nextVal)) return;
        dirtyRef.current = true;
        onPreviewValue(nextVal);
        if (!draggingRef.current) {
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
      onPointerUp={endGesture}
      onPointerCancel={endGesture}
      onKeyUp={(e) => {
        if (KEYBOARD_COMMIT_KEYS.has(e.key)) endGesture();
      }}
      onBlur={endGesture}
    />
  );
}
