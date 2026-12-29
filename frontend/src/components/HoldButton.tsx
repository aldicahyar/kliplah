import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
} from "react";

export const HOLD_MS = 800;

export interface HoldButtonProps {
  label: string;
  ariaLabel: string;
  disabled?: boolean;
  onHold: () => void;
  onShort: () => void;
}

/**
 * The action usually removes the button while the key is still down. Without this, the repeated keydown events
 * would reach the page and scroll it or trigger its shortcuts.
 */
function swallowHeldKey(key: string): void {
  const onKeyDown = (event: globalThis.KeyboardEvent) => {
    if (event.key !== key || !event.repeat) return;
    event.preventDefault();
    event.stopPropagation();
  };
  const stop = () => {
    window.removeEventListener("keydown", onKeyDown, true);
    window.removeEventListener("keyup", stop, true);
    window.removeEventListener("blur", stop);
  };
  window.addEventListener("keydown", onKeyDown, true);
  window.addEventListener("keyup", stop, true);
  window.addEventListener("blur", stop);
}

/** Press-and-hold button (pointer, touch, Enter, Space) with CSS progress fill. */
export function HoldButton({
  label,
  ariaLabel,
  disabled = false,
  onHold,
  onShort,
}: HoldButtonProps) {
  const [holding, setHolding] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const holdingRef = useRef(false);
  const firedRef = useRef(false);
  const suppressClickRef = useRef(false);
  const onHoldRef = useRef(onHold);
  onHoldRef.current = onHold;
  const onShortRef = useRef(onShort);
  onShortRef.current = onShort;

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const cancel = useCallback(() => {
    clearTimer();
    holdingRef.current = false;
    firedRef.current = false;
    suppressClickRef.current = false;
    setHolding(false);
  }, [clearTimer]);

  useEffect(() => clearTimer, [clearTimer]);

  const startHold = useCallback((heldKey?: string) => {
    clearTimer();
    holdingRef.current = true;
    firedRef.current = false;
    setHolding(true);
    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      holdingRef.current = false;
      firedRef.current = true;
      setHolding(false);
      if (heldKey !== undefined) swallowHeldKey(heldKey);
      onHoldRef.current();
    }, HOLD_MS);
  }, [clearTimer]);

  const finishHold = useCallback(() => {
    const wasHolding = holdingRef.current;
    const wasFired = firedRef.current;
    clearTimer();
    holdingRef.current = false;
    firedRef.current = false;
    setHolding(false);
    if (wasHolding && !wasFired) {
      onShortRef.current();
    }
  }, [clearTimer]);

  const handlePointerDown = (event: PointerEvent<HTMLButtonElement>) => {
    event.stopPropagation();
    if (disabled) return;
    if (event.button !== 0) return;
    suppressClickRef.current = false;
    startHold();
  };

  const handlePointerUp = (event: PointerEvent<HTMLButtonElement>) => {
    event.stopPropagation();
    if (holdingRef.current || firedRef.current) {
      suppressClickRef.current = true;
      finishHold();
    }
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    event.stopPropagation();
    if (disabled || event.repeat) return;
    suppressClickRef.current = false;
    startHold(event.key);
  };

  const handleKeyUp = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    event.stopPropagation();
    if (holdingRef.current || firedRef.current) {
      suppressClickRef.current = true;
      finishHold();
    }
  };

  const handleClick = (event: MouseEvent<HTMLButtonElement>) => {
    event.stopPropagation();
    if (suppressClickRef.current) {
      suppressClickRef.current = false;
      return;
    }
    if (disabled) return;
    onShortRef.current();
  };

  const handleContextMenu = (event: MouseEvent<HTMLButtonElement>) => {
    event.stopPropagation();
    if (holdingRef.current) {
      event.preventDefault();
    }
  };

  return (
    <button
      type="button"
      className={`link-act is-sub hold-btn${holding ? " is-holding" : ""}`}
      aria-label={ariaLabel}
      disabled={disabled}
      onPointerDown={handlePointerDown}
      onPointerUp={handlePointerUp}
      onPointerLeave={cancel}
      onPointerCancel={cancel}
      onBlur={cancel}
      onKeyDown={handleKeyDown}
      onKeyUp={handleKeyUp}
      onClick={handleClick}
      onContextMenu={handleContextMenu}
    >
      <span
        className="hold-btn-fill"
        style={holding ? { transitionDuration: `${HOLD_MS}ms` } : undefined}
        aria-hidden="true"
      />
      <span className="hold-btn-label">{label}</span>
    </button>
  );
}
