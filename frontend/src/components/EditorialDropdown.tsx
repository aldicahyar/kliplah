import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
} from "react";

export interface DropdownOption {
  value: string;
  label: string;
  disabled?: boolean;
}

export interface EditorialDropdownProps {
  id?: string;
  name?: string;
  value: string;
  options: DropdownOption[];
  onChange: (value: string) => void;
  ariaLabel?: string;
  placeholder?: string;
  variant?: "default" | "rail";
  disabled?: boolean;
}

type MenuState = "closed" | "open" | "closing";

const CLOSE_ANIMATION_FALLBACK_MS = 140;
const TYPEAHEAD_RESET_MS = 450;

function normalizeTypeahead(text: string): string {
  return text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim();
}

function prefersReducedMotion(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return false;
  }
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/**
 * Accessible editorial dropdown with WAI-ARIA `listbox`/`option` semantics, height-reveal
 * animation, staggered items, upward viewport flip, full keyboard navigation, and optional form input.
 */
export function EditorialDropdown({
  id,
  name,
  value,
  options,
  onChange,
  ariaLabel,
  placeholder = "Pilih opsi",
  variant = "default",
  disabled = false,
}: EditorialDropdownProps) {
  const generatedId = useId();
  const triggerId = id ?? generatedId;
  const listboxId = `${triggerId}-listbox`;

  const [menuState, setMenuState] = useState<MenuState>("closed");
  const [placeUpward, setPlaceUpward] = useState(false);

  const selectedIndex = useMemo(
    () => options.findIndex((opt) => opt.value === value),
    [options, value],
  );
  const [activeIndex, setActiveIndex] = useState(() => Math.max(0, selectedIndex));

  const rootRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const optionRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const closeTimerRef = useRef<number | null>(null);
  const typeBufferRef = useRef("");
  const typeTimerRef = useRef<number | null>(null);

  const isMenuRendered = menuState !== "closed";
  const isOpen = menuState === "open";
  const selectedOption = options.find((opt) => opt.value === value) ?? options[0];

  const clearCloseTimer = useCallback(() => {
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  }, []);

  const clearTypeTimer = useCallback(() => {
    if (typeTimerRef.current !== null) {
      window.clearTimeout(typeTimerRef.current);
      typeTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    return () => {
      clearCloseTimer();
      clearTypeTimer();
    };
  }, [clearCloseTimer, clearTypeTimer]);

  const finishClose = useCallback(() => {
    clearCloseTimer();
    setMenuState("closed");
  }, [clearCloseTimer]);

  const closeMenu = useCallback(
    (restoreFocus = false) => {
      clearCloseTimer();
      if (menuState === "closed") return;

      const menuEl = menuRef.current;
      const animDuration =
        menuEl && typeof window.getComputedStyle === "function"
          ? Number.parseFloat(window.getComputedStyle(menuEl).animationDuration || "0")
          : 0;
      const shouldAnimate =
        menuState === "open" &&
        !prefersReducedMotion() &&
        Number.isFinite(animDuration) &&
        animDuration > 0;

      if (shouldAnimate) {
        setMenuState("closing");
        closeTimerRef.current = window.setTimeout(
          () => setMenuState("closed"),
          CLOSE_ANIMATION_FALLBACK_MS,
        );
      } else {
        setMenuState("closed");
      }

      if (restoreFocus) {
        triggerRef.current?.focus();
      }
    },
    [clearCloseTimer, menuState],
  );

  const openMenu = useCallback(
    (initialIndex?: number) => {
      if (disabled || options.length === 0) return;
      clearCloseTimer();
      const targetIndex =
        typeof initialIndex === "number"
          ? Math.max(0, Math.min(options.length - 1, initialIndex))
          : Math.max(0, selectedIndex);
      setActiveIndex(targetIndex);
      setMenuState("open");
    },
    [clearCloseTimer, disabled, options.length, selectedIndex],
  );

  useLayoutEffect(() => {
    if (!isOpen) return;
    const rect = rootRef.current?.getBoundingClientRect();
    if (!rect || typeof window === "undefined" || window.innerHeight <= 0) {
      setPlaceUpward(false);
      return;
    }
    const spaceBelow = window.innerHeight - rect.bottom;
    const spaceAbove = rect.top;
    setPlaceUpward(spaceBelow < 220 && spaceAbove > spaceBelow);
  }, [isOpen, options.length]);

  useEffect(() => {
    if (!isOpen) return;
    const activeEl = optionRefs.current[activeIndex];
    if (activeEl && typeof activeEl.scrollIntoView === "function") {
      activeEl.scrollIntoView({ block: "nearest" });
    }
  }, [activeIndex, isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    const handlePointerDown = (event: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) {
        closeMenu(false);
      }
    };
    const handleGlobalEscape = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        closeMenu(false);
      }
    };
    const handleCloseAll = () => {
      closeMenu(false);
    };
    document.addEventListener("mousedown", handlePointerDown);
    document.addEventListener("keydown", handleGlobalEscape);
    window.addEventListener("kliplah:close-dropdowns", handleCloseAll);
    return () => {
      document.removeEventListener("mousedown", handlePointerDown);
      document.removeEventListener("keydown", handleGlobalEscape);
      window.removeEventListener("kliplah:close-dropdowns", handleCloseAll);
    };
  }, [closeMenu, isOpen]);

  const handleSelectOption = (nextValue: string) => {
    onChange(nextValue);
    closeMenu(true);
  };

  const handleTypeaheadJump = (char: string) => {
    if (options.length === 0) return;
    clearTypeTimer();
    const nextChar = normalizeTypeahead(char);
    if (!nextChar) return;

    const buffer = `${typeBufferRef.current}${nextChar}`;
    typeBufferRef.current = buffer;
    typeTimerRef.current = window.setTimeout(() => {
      typeBufferRef.current = "";
    }, TYPEAHEAD_RESET_MS);

    const findMatch = (query: string, startOffset: number): number => {
      for (let i = 0; i < options.length; i += 1) {
        const idx = (startOffset + i) % options.length;
        if (normalizeTypeahead(options[idx].label).startsWith(query)) {
          return idx;
        }
      }
      return -1;
    };

    let matched = buffer.length > 1 ? findMatch(buffer, Math.max(0, activeIndex)) : -1;
    if (matched < 0) {
      typeBufferRef.current = nextChar;
      matched = findMatch(nextChar, (activeIndex + 1) % options.length);
    }
    if (matched >= 0) {
      setActiveIndex(matched);
    }
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (disabled) return;

    if (!isOpen) {
      if (
        event.key === "ArrowDown" ||
        event.key === "ArrowUp" ||
        event.key === "Enter" ||
        event.key === " "
      ) {
        event.preventDefault();
        event.stopPropagation();
        openMenu(selectedIndex >= 0 ? selectedIndex : 0);
      }
      return;
    }

    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      closeMenu(true);
      return;
    }
    if (event.key === "Tab") {
      closeMenu(false);
      return;
    }
    if (event.key === "ArrowDown") {
      event.preventDefault();
      event.stopPropagation();
      if (options.length > 0) {
        setActiveIndex((prev) => (prev + 1) % options.length);
      }
      return;
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      event.stopPropagation();
      if (options.length > 0) {
        setActiveIndex((prev) => (prev - 1 + options.length) % options.length);
      }
      return;
    }
    if (event.key === "Home") {
      event.preventDefault();
      event.stopPropagation();
      setActiveIndex(0);
      return;
    }
    if (event.key === "End") {
      event.preventDefault();
      event.stopPropagation();
      setActiveIndex(Math.max(0, options.length - 1));
      return;
    }
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      event.stopPropagation();
      const candidate = options[activeIndex];
      if (candidate && !candidate.disabled) {
        handleSelectOption(candidate.value);
      }
      return;
    }
    if (
      event.key.length === 1 &&
      !event.ctrlKey &&
      !event.metaKey &&
      !event.altKey
    ) {
      event.preventDefault();
      event.stopPropagation();
      handleTypeaheadJump(event.key);
    }
  };

  return (
    <div
      className={`ed-dropdown${isOpen ? " is-open" : ""}${variant === "rail" ? " ed-dropdown--rail" : ""}${disabled ? " is-disabled" : ""}`}
      ref={rootRef}
      onKeyDown={handleKeyDown}
    >
      {name ? <input type="hidden" name={name} value={value} /> : null}
      <button
        ref={triggerRef}
        id={triggerId}
        type="button"
        className="ed-dropdown-trigger"
        disabled={disabled}
        aria-label={ariaLabel}
        aria-describedby={`${triggerId}-val`}
        aria-haspopup="listbox"
        aria-expanded={isOpen}
        aria-controls={isMenuRendered ? listboxId : undefined}
        onClick={() => {
          if (isOpen) {
            closeMenu(false);
          } else {
            openMenu(selectedIndex >= 0 ? selectedIndex : 0);
          }
        }}
      >
        <span id={`${triggerId}-val`} className="ed-dropdown-value">
          {selectedOption?.label ?? placeholder}
        </span>
        <span className="ed-dropdown-chevron" aria-hidden="true">
          ▾
        </span>
      </button>

      {isMenuRendered ? (
        <div
          ref={menuRef}
          id={listboxId}
          role="listbox"
          aria-label={ariaLabel}
          aria-labelledby={!ariaLabel ? triggerId : undefined}
          aria-hidden={menuState === "closing" ? "true" : undefined}
          className={[
            "ed-dropdown-menu",
            menuState === "open" ? "is-opening" : "",
            menuState === "closing" ? "is-closing" : "",
            placeUpward ? "is-upward" : "",
          ]
            .filter(Boolean)
            .join(" ")}
          onAnimationEnd={(event) => {
            if (event.target === event.currentTarget && menuState === "closing") {
              finishClose();
            }
          }}
        >
          {options.map((opt, idx) => {
            const isSelected = opt.value === value;
            const isActive = idx === activeIndex;
            return (
              <button
                key={opt.value}
                ref={(el) => {
                  optionRefs.current[idx] = el;
                }}
                id={`${listboxId}-opt-${idx}`}
                type="button"
                role="option"
                aria-selected={isSelected}
                disabled={opt.disabled}
                tabIndex={-1}
                style={{ "--item-index": idx } as CSSProperties}
                className={`ed-dropdown-item${isSelected ? " is-selected" : ""}${isActive ? " is-active" : ""}`}
                onMouseEnter={() => setActiveIndex(idx)}
                onClick={() => {
                  if (!opt.disabled) handleSelectOption(opt.value);
                }}
              >
                <span>{opt.label}</span>
                {isSelected ? <span className="ed-dropdown-check">●</span> : null}
              </button>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}
