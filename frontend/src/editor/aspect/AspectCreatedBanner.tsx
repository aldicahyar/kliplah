import { useRef, type MouseEvent } from "react";
import { Link, useNavigate } from "react-router-dom";
import type { CreatedAspectClip } from "./useAspectActions";

export interface AspectCreatedBannerProps {
  created: CreatedAspectClip;
  locked: boolean;
  flushNow: () => Promise<boolean>;
  onDismiss: () => void;
}

/** Notice after duplicating a clip; "Buka" saves this clip's pending edits before leaving it. */
export function AspectCreatedBanner({ created, locked, flushNow, onDismiss }: AspectCreatedBannerProps) {
  const navigate = useNavigate();
  const lockedRef = useRef(locked);
  lockedRef.current = locked;
  const href = `/siap-render/${encodeURIComponent(created.id)}/sunting`;

  const openCopy = async (event: MouseEvent<HTMLAnchorElement>) => {
    // A new tab or window does not leave this editor, so the browser handles it.
    if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    const saved = await flushNow();
    // Locked clips make flushNow() return false by design; there is nothing left to save then.
    if (saved || lockedRef.current) navigate(href);
  };

  return (
    <div className="editor-banner is-actions" role="status">
      <span>{`Klip ${created.aspect} dibuat.`}</span>
      <Link to={href} className="editor-btn" onClick={(event) => void openCopy(event)}>
        Buka
      </Link>
      <button type="button" className="editor-btn" onClick={onDismiss}>
        Tutup
      </button>
    </div>
  );
}
