import { useEffect, useId, useRef } from "react";
import { REVIEW_SHORTCUT_GROUPS } from "../lib/reviewShortcuts";

export interface ShortcutHelpProps {
  open: boolean;
  onClose: () => void;
}

/** Editorial keyboard shortcut reference panel for `/tinjau`. */
export function ShortcutHelp({ open, onClose }: ShortcutHelpProps) {
  const titleId = useId();
  const dialogRef = useRef<HTMLElement | null>(null);
  const prevFocusRef = useRef<HTMLElement | null>(null);
  const wasOpenRef = useRef(false);

  useEffect(() => {
    if (open && !wasOpenRef.current) {
      prevFocusRef.current =
        document.activeElement instanceof HTMLElement ? document.activeElement : null;
      dialogRef.current?.focus();
    } else if (!open && wasOpenRef.current) {
      prevFocusRef.current?.focus();
      prevFocusRef.current = null;
    }
    wasOpenRef.current = open;
  }, [open]);

  if (!open) return null;

  return (
    <section
      ref={dialogRef}
      className="shortcut-help"
      role="dialog"
      aria-labelledby={titleId}
      tabIndex={-1}
    >
      <div className="shortcut-help-head">
        <h2 id={titleId} className="shortcut-help-title">
          Pintasan keyboard
        </h2>
        <button type="button" className="link-act" onClick={onClose}>
          Tutup
        </button>
      </div>
      <div className="shortcut-help-groups">
        {REVIEW_SHORTCUT_GROUPS.map((group) => (
          <div key={group.title} className="shortcut-help-group">
            <h3 className="caps shortcut-help-group-title">{group.title}</h3>
            <dl className="shortcut-help-list">
              {group.items.map((item) => (
                <div key={item.label} className="shortcut-help-row">
                  <dt className="shortcut-help-keys">
                    {item.keys.map((key) => (
                      <kbd key={key} className="ed-kbd">
                        {key}
                      </kbd>
                    ))}
                  </dt>
                  <dd className="shortcut-help-label">{item.label}</dd>
                </div>
              ))}
            </dl>
          </div>
        ))}
      </div>
    </section>
  );
}
