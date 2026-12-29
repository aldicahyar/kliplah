import { useCallback, useLayoutEffect, useRef, useState, type FocusEvent } from "react";
import type { Notice, NoticeIcon, NoticeId } from "./notice";
import { useCapsuleMorph } from "./useCapsuleMorph";

export interface NoticeCapsuleProps {
  notice: Notice | null;
  onAction: (id: NoticeId) => void;
  onHoverChange: (hovered: boolean) => void;
  onFocusChange: (focused: boolean) => void;
}

const ICON_PATHS: Record<NoticeIcon, string> = {
  done: "M3 8.5l3.2 3.2L13 4.8",
  info: "M8 7v5M8 4v.5",
};

/** The capsule itself. It never takes focus; the provider pauses its timer from the two callbacks. */
export function NoticeCapsule({ notice, onAction, onHoverChange, onFocusChange }: NoticeCapsuleProps) {
  const layerRef = useRef<HTMLDivElement | null>(null);
  const capsuleRef = useRef<HTMLDivElement | null>(null);
  const contentRef = useRef<HTMLDivElement | null>(null);
  // The last notice stays rendered while the capsule closes.
  const [held, setHeld] = useState<Notice | null>(notice);
  if (notice && held !== notice) setHeld(notice);
  const shown = notice ?? held;
  const closing = !notice && held !== null;
  const id = notice?.id ?? null;
  const release = useCallback(() => setHeld(null), []);

  useCapsuleMorph({ layerRef, capsuleRef, contentRef, id: shown?.id ?? null, closing, onClosed: release });

  // A focused button that leaves the DOM sends no blur, and a removed capsule sends no mouseleave.
  useLayoutEffect(() => {
    onFocusChange(id !== null && Boolean(capsuleRef.current?.contains(document.activeElement)));
    if (id === null) onHoverChange(false);
  }, [id, onFocusChange, onHoverChange]);

  const handleBlur = (event: FocusEvent<HTMLDivElement>) => {
    if (!event.currentTarget.contains(event.relatedTarget)) onFocusChange(false);
  };

  return (
    <div ref={layerRef} className="notice-layer" popover="manual">
      {shown ? (
        <div
          ref={capsuleRef}
          className="notice-capsule"
          role="group"
          aria-label="Notifikasi"
          // A closing capsule leaves without a mouseleave, so its hover must not be counted.
          onMouseEnter={() => {
            if (!closing) onHoverChange(true);
          }}
          onMouseLeave={() => onHoverChange(false)}
          onFocus={() => onFocusChange(true)}
          onBlur={handleBlur}
        >
          <div ref={contentRef} className="notice-content">
            <svg className="icon notice-icon" viewBox="0 0 16 16" aria-hidden="true" data-icon={shown.icon ?? "done"}>
              <path d={ICON_PATHS[shown.icon ?? "done"]} />
            </svg>
            <span className="notice-message">{shown.message}</span>
            {shown.action ? (
              <button type="button" className="notice-action" disabled={closing} onClick={() => onAction(shown.id)}>
                {shown.action.label}
              </button>
            ) : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}
