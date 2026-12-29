import { useCallback, useEffect, useRef, useState } from "react";
import type { EditorCategory } from "./EditorLibrary";

/** Sub-pixel tolerance so scrolled-to-bottom rails still clear the bottom fade. */
const SCROLL_EDGE_EPSILON_PX = 2;

export interface LibraryRailProps {
  categories: ReadonlyArray<{ id: EditorCategory; label: string }>;
  activeCategory: EditorCategory;
  onSelect: (category: EditorCategory) => void;
}

export function LibraryRail({ categories, activeCategory, onSelect }: LibraryRailProps) {
  const railRef = useRef<HTMLElement | null>(null);
  const [showBottomFade, setShowBottomFade] = useState(false);

  const updateFade = useCallback(() => {
    const el = railRef.current;
    if (!el) return;
    const canScroll = el.scrollHeight > el.clientHeight + SCROLL_EDGE_EPSILON_PX;
    const atBottom = el.scrollTop + el.clientHeight >= el.scrollHeight - SCROLL_EDGE_EPSILON_PX;
    setShowBottomFade(canScroll && !atBottom);
  }, []);

  useEffect(() => {
    const el = railRef.current;
    if (!el) return;
    let cancelled = false;
    updateFade();
    el.addEventListener("scroll", updateFade, { passive: true });
    window.addEventListener("resize", updateFade);
    const observer =
      typeof ResizeObserver !== "undefined" ? new ResizeObserver(updateFade) : null;
    observer?.observe(el);
    if (typeof document !== "undefined" && document.fonts?.ready) {
      void document.fonts.ready.then(() => {
        if (!cancelled) updateFade();
      });
    }
    return () => {
      cancelled = true;
      el.removeEventListener("scroll", updateFade);
      window.removeEventListener("resize", updateFade);
      observer?.disconnect();
    };
  }, [updateFade, categories, activeCategory]);

  return (
    <div className="editor-library-rail-wrap">
      <nav ref={railRef} className="editor-library-rail" aria-label="Kategori pustaka">
        {categories.map((item) => {
          const active = item.id === activeCategory;
          return (
            <button
              key={item.id}
              type="button"
              className={`editor-library-cat${active ? " is-active" : ""}`}
              aria-pressed={active}
              onClick={() => onSelect(item.id)}
            >
              {item.label}
            </button>
          );
        })}
      </nav>
      <div
        className={`editor-library-rail-fade${showBottomFade ? " is-visible" : ""}`}
        aria-hidden="true"
      />
    </div>
  );
}
