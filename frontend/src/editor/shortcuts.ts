export type EditorKey =
  | "toggle"
  | "pause"
  | "frameBack"
  | "frameFwd"
  | "secBack"
  | "secFwd"
  | "home"
  | "end"
  | "delete"
  | "undo"
  | "redo"
  | "escape"
  | "split"
  | "trimStart"
  | "trimEnd"
  | "duplicate"
  | "magnet"
  | "zoomIn"
  | "zoomOut";

export interface ShortcutEntry {
  keys: string;
  label: string;
}

export interface ShortcutGroup {
  title: string;
  items: ShortcutEntry[];
}

export const EDITOR_SHORTCUT_GROUPS: ShortcutGroup[] = [
  {
    title: "Pemutaran & navigasi",
    items: [
      { keys: "Spasi", label: "Putar atau jeda" },
      { keys: "J / K / L", label: "Mundur 1 detik / jeda / maju 1 detik" },
      { keys: "Panah kiri / kanan", label: "Mundur / maju 1 bingkai (atau geser unsur terpilih)" },
      { keys: "Shift + panah kiri / kanan", label: "Mundur / maju 1 detik" },
      { keys: "Home / End", label: "Ke awal / akhir klip" },
    ],
  },
  {
    title: "Suntingan & riwayat",
    items: [
      { keys: "S atau Ctrl+B", label: "Potong di playhead" },
      { keys: "Q / W", label: "Pangkas awal / akhir unsur ke playhead" },
      { keys: "Delete / Backspace", label: "Hapus unsur terpilih" },
      { keys: "Ctrl+D", label: "Duplikat label terpilih" },
      { keys: "Ctrl+Z", label: "Urungkan" },
      { keys: "Ctrl+Shift+Z / Ctrl+Y", label: "Ulangi" },
    ],
  },
  {
    title: "Tampilan",
    items: [
      { keys: "N", label: "Magnet nyala/mati" },
      { keys: "Ctrl + = / Ctrl + -", label: "Zoom lajur waktu" },
      { keys: "Esc", label: "Batalkan pilihan / batal mengetik" },
      { keys: "?", label: "Buka / tutup daftar pintasan" },
    ],
  },
];

function isRangeInput(el: EventTarget | null): boolean {
  if (!el || typeof el !== "object") return false;
  const node = el as { tagName?: string; type?: string };
  return (node.tagName ?? "").toUpperCase() === "INPUT" && (node.type ?? "").toLowerCase() === "range";
}

export function isTypingTarget(el: EventTarget | null): boolean {
  if (!el || typeof el !== "object") return false;
  if (isRangeInput(el)) return false;
  const node = el as { tagName?: string; isContentEditable?: boolean; contentEditable?: string };
  const tag = (node.tagName ?? "").toUpperCase();
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  if (node.isContentEditable) return true;
  if (node.contentEditable === "true" || node.contentEditable === "") return true;
  return false;
}

const INTERACTIVE_ROLES = new Set([
  "button",
  "slider",
  "separator",
  "checkbox",
  "tab",
  "menuitem",
]);

function isInteractiveControl(el: EventTarget | null): boolean {
  if (!el || typeof el !== "object") return false;
  const node = el as { tagName?: string; getAttribute?: (name: string) => string | null };
  const tag = (node.tagName ?? "").toUpperCase();
  if (tag === "BUTTON" || tag === "A" || tag === "SUMMARY") return true;
  const role = node.getAttribute?.("role")?.toLowerCase();
  return Boolean(role && INTERACTIVE_ROLES.has(role));
}

export function editorKeyAction(e: KeyboardEvent): EditorKey | null {
  if (isTypingTarget(e.target)) return null;

  const mod = e.ctrlKey || e.metaKey;
  const key = e.key;

  // Range sliders keep arrows/Home/End/PageUp/PageDown/Delete, while Space and undo/redo still run.
  if (isRangeInput(e.target)) {
    if (mod && !e.altKey) {
      const lower = key.toLowerCase();
      if (lower === "z") return e.shiftKey ? "redo" : "undo";
      if (lower === "y") return "redo";
    }
    if (!mod && !e.altKey && (key === " " || e.code === "Space")) {
      return "toggle";
    }
    return null;
  }

  if (mod && !e.altKey) {
    const lower = key.toLowerCase();
    if (lower === "z") {
      return e.shiftKey ? "redo" : "undo";
    }
    if (lower === "y") {
      return "redo";
    }
    if (lower === "b") {
      return "split";
    }
    if (lower === "d") {
      return "duplicate";
    }
    if (key === "=" || key === "+" || e.code === "Equal" || e.code === "NumpadAdd") {
      return "zoomIn";
    }
    if (key === "-" || e.code === "Minus" || e.code === "NumpadSubtract") {
      return "zoomOut";
    }
    return null;
  }

  if (e.altKey) return null;

  if (!e.shiftKey) {
    const lower = key.toLowerCase();
    if (lower === "s") return "split";
    if (lower === "q") return "trimStart";
    if (lower === "w") return "trimEnd";
    if (lower === "n") return "magnet";
    if (lower === "j") return "secBack";
    if (lower === "k") return "pause";
    if (lower === "l") return "secFwd";
  }

  if (key === " " || e.code === "Space") {
    return isInteractiveControl(e.target) ? null : "toggle";
  }
  if (key === "ArrowLeft") return e.shiftKey ? "secBack" : "frameBack";
  if (key === "ArrowRight") return e.shiftKey ? "secFwd" : "frameFwd";
  if (key === "Home") return "home";
  if (key === "End") return "end";
  if (key === "Delete" || key === "Backspace") return "delete";
  if (key === "Escape") return "escape";

  return null;
}

/** While a modal is open the editor behind it must not react to keys, wherever focus landed. */
export function isModalDialogOpen(): boolean {
  return document.querySelector("dialog[open]") !== null;
}
