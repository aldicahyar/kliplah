export const LOGO_ANCHOR_OPTIONS = [
  { value: "top-left", label: "Kiri atas" },
  { value: "top-right", label: "Kanan atas" },
  { value: "top-center", label: "Tengah atas" },
  { value: "bottom-left", label: "Kiri bawah" },
  { value: "bottom-right", label: "Kanan bawah" },
] as const;

export type LogoAnchor = (typeof LOGO_ANCHOR_OPTIONS)[number]["value"];
