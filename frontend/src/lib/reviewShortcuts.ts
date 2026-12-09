export interface ShortcutItem {
  keys: string[];
  label: string;
}

export interface ShortcutGroup {
  title: string;
  items: ShortcutItem[];
}

export const REVIEW_SHORTCUT_GROUPS: ShortcutGroup[] = [
  {
    title: "Navigasi",
    items: [
      { keys: ["J", "↓"], label: "Klip berikutnya" },
      { keys: ["K", "↑"], label: "Klip sebelumnya" },
    ],
  },
  {
    title: "Keputusan",
    items: [
      { keys: ["A"], label: "Setuju ke siap render" },
      { keys: ["X"], label: "Tolak" },
      { keys: ["Z"], label: "Batalkan keputusan terakhir (6 detik)" },
      { keys: ["Esc"], label: "Batal pilih" },
    ],
  },
  {
    title: "Pemutar",
    items: [
      { keys: ["Spasi"], label: "Buka pratinjau / putar / jeda" },
      { keys: ["←", "→"], label: "Mundur / maju 5 detik" },
      { keys: ["L"], label: "Putar berulang" },
    ],
  },
  {
    title: "Sunting",
    items: [
      { keys: ["H"], label: "Tulis hook sendiri" },
      { keys: ["C"], label: "Buka / tutup caption" },
    ],
  },
  {
    title: "Umum",
    items: [
      { keys: ["/", "Ctrl+K"], label: "Cari" },
      { keys: ["["], label: "Buka/tutup menu samping" },
      { keys: ["?"], label: "Tampilkan pintasan ini" },
    ],
  },
];

export const REVIEW_FOOTNOTE_ITEMS: ShortcutItem[] = [
  { keys: ["J/K"], label: "pindah" },
  { keys: ["Spasi"], label: "putar/jeda" },
  { keys: ["A"], label: "setuju" },
  { keys: ["X"], label: "tolak" },
  { keys: ["Z"], label: "batalkan" },
  { keys: ["?"], label: "semua pintasan" },
];

export function reviewFootnote(): string {
  return REVIEW_FOOTNOTE_ITEMS.map((item) => `${item.keys.join("/")} ${item.label}`).join(" · ");
}
