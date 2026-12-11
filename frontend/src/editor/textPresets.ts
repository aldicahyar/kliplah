import type { TextPreset } from "./doc";

export const TEXT_PRESETS: TextPreset[] = [
  {
    id: "teks-biasa",
    name: "Teks biasa",
    style: {
      size: 56,
      color: "#FFFFFF",
      box: { enabled: false, color: "#000000", opacity: 0.6, padding: 16 },
    },
  },
  {
    id: "judul-besar",
    name: "Judul besar",
    style: {
      size: 76,
      color: "#FFFFFF",
      box: { enabled: false, color: "#000000", opacity: 0.6, padding: 16 },
    },
  },
  {
    id: "kotak-hitam",
    name: "Kotak hitam",
    style: {
      size: 52,
      color: "#FFFFFF",
      box: { enabled: true, color: "#000000", opacity: 0.75, padding: 16 },
    },
  },
  {
    id: "kotak-putih",
    name: "Kotak putih",
    style: {
      size: 52,
      color: "#1C1D14",
      box: { enabled: true, color: "#FFFFFF", opacity: 0.92, padding: 16 },
    },
  },
  {
    id: "teks-kecil",
    name: "Teks kecil",
    style: {
      size: 40,
      color: "#DED0B0",
      box: { enabled: false, color: "#000000", opacity: 0.6, padding: 12 },
    },
  },
  {
    id: "sorotan",
    name: "Sorotan",
    style: {
      size: 56,
      color: "#1C1D14",
      box: { enabled: true, color: "#FFD21F", opacity: 0.95, padding: 18 },
    },
  },
];
