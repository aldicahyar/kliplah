import { useEffect, useLayoutEffect, useRef, useState } from "react";

export interface BlockMenuItem {
  id: string;
  label: string;
  disabled?: boolean;
  onSelect?: () => void;
  children?: BlockMenuItem[];
}

export interface BlockMenuProps {
  anchor: { x: number; y: number };
  items: BlockMenuItem[];
  onClose: () => void;
  label?: string;
}

export function BlockMenu({ anchor, items, onClose, label = "Aksi blok" }: BlockMenuProps) {
  const menuRef = useRef<HTMLDivElement>(null);
  const focusSubRef = useRef<string | null>(null);
  const [openSubId, setOpenSubId] = useState<string | null>(null);
  const [pos, setPos] = useState(anchor);

  useEffect(() => {
    if (!openSubId || focusSubRef.current !== openSubId) return;
    focusSubRef.current = null;
    const sub = menuRef.current?.querySelector<HTMLButtonElement>(
      '.editor-block-submenu [role="menuitem"]',
    );
    sub?.focus();
  }, [openSubId]);

  useLayoutEffect(() => {
    const el = menuRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const maxX = Math.max(4, window.innerWidth - rect.width - 4);
    const maxY = Math.max(4, window.innerHeight - rect.height - 4);
    setPos({
      x: Math.max(4, Math.min(anchor.x, maxX)),
      y: Math.max(4, Math.min(anchor.y, maxY)),
    });
  }, [anchor.x, anchor.y]);

  useEffect(() => {
    const first = menuRef.current?.querySelector<HTMLButtonElement>('[role="menuitem"]');
    first?.focus();
  }, []);

  useEffect(() => {
    const onPointerDown = (e: PointerEvent | MouseEvent) => {
      const target = e.target as Node | null;
      if (menuRef.current && target && !menuRef.current.contains(target)) {
        onClose();
      }
    };
    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("mousedown", onPointerDown, true);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("mousedown", onPointerDown, true);
    };
  }, [onClose]);

  const moveFocus = (container: HTMLElement | null, dir: 1 | -1, current: HTMLButtonElement) => {
    if (!container) return;
    const selector = container.classList.contains("editor-block-menu")
      ? ':scope > .editor-block-menu-entry > [role="menuitem"]'
      : ':scope > [role="menuitem"]';
    const btns = Array.from(container.querySelectorAll<HTMLButtonElement>(selector));
    if (btns.length === 0) return;
    const idx = btns.indexOf(current);
    const nextIdx = idx === -1 ? 0 : (idx + dir + btns.length) % btns.length;
    btns[nextIdx].focus();
  };

  const handleMenuKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    e.stopPropagation();
    if (e.key === "Escape") {
      e.preventDefault();
      onClose();
      return;
    }
    const target = e.target as HTMLButtonElement | null;
    if (!target || target.getAttribute("role") !== "menuitem") return;
    const container = target.closest<HTMLElement>('[role="menu"]');

    if (e.key === "ArrowDown") {
      e.preventDefault();
      moveFocus(container, 1, target);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      moveFocus(container, -1, target);
    }
  };

  return (
    <div
      ref={menuRef}
      className="editor-block-menu"
      role="menu"
      aria-label={label}
      style={{ left: `${pos.x}px`, top: `${pos.y}px` }}
      onKeyDown={handleMenuKeyDown}
    >
      {items.map((item) => {
        const hasChildren = Boolean(item.children && item.children.length > 0);
        const subOpen = hasChildren && openSubId === item.id;
        return (
          <div key={item.id} className="editor-block-menu-entry">
            <button
              type="button"
              role="menuitem"
              className="editor-block-menu-item"
              aria-disabled={item.disabled || undefined}
              aria-haspopup={hasChildren ? "menu" : undefined}
              aria-expanded={hasChildren ? subOpen : undefined}
              onMouseEnter={() => {
                if (hasChildren && !item.disabled) setOpenSubId(item.id);
                else if (!hasChildren) setOpenSubId(null);
              }}
              onClick={() => {
                if (item.disabled) return;
                if (hasChildren) {
                  setOpenSubId((v) => (v === item.id ? null : item.id));
                  return;
                }
                item.onSelect?.();
                onClose();
              }}
              onKeyDown={(e) => {
                if (hasChildren && !item.disabled && e.key === "ArrowRight") {
                  e.preventDefault();
                  e.stopPropagation();
                  focusSubRef.current = item.id;
                  setOpenSubId(item.id);
                } else if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  e.stopPropagation();
                  if (item.disabled) return;
                  if (hasChildren) {
                    setOpenSubId(item.id);
                    return;
                  }
                  item.onSelect?.();
                  onClose();
                }
              }}
            >
              <span>{item.label}</span>
              {hasChildren ? <span aria-hidden="true">&rsaquo;</span> : null}
            </button>

            {subOpen && item.children ? (
              <div
                className="editor-block-submenu"
                role="menu"
                aria-label={item.label}
                onKeyDown={(e) => {
                  if (e.key === "ArrowLeft") {
                    e.preventDefault();
                    e.stopPropagation();
                    const parentBtn = e.currentTarget.parentElement?.querySelector<HTMLButtonElement>(
                      ':scope > [role="menuitem"]',
                    );
                    setOpenSubId(null);
                    parentBtn?.focus();
                  }
                }}
              >
                {item.children.map((sub) => (
                  <button
                    key={sub.id}
                    type="button"
                    role="menuitem"
                    className="editor-block-menu-item"
                    aria-disabled={sub.disabled || undefined}
                    onClick={() => {
                      if (sub.disabled) return;
                      sub.onSelect?.();
                      onClose();
                    }}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        e.stopPropagation();
                        if (sub.disabled) return;
                        sub.onSelect?.();
                        onClose();
                      }
                    }}
                  >
                    {sub.label}
                  </button>
                ))}
              </div>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}
