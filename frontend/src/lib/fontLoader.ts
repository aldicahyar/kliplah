import metricsData from "../../../shared/font_metrics.json";

interface WinFontMetrics {
  units_per_em: number;
  win_ascent: number;
  win_descent: number;
}

const FONT_METRICS: Readonly<Record<string, Partial<WinFontMetrics>>> = metricsData;
const loadedFonts = new Map<string, Promise<void>>();

function pct(value: number, unitsPerEm: number): string {
  return `${((value / unitsPerEm) * 100).toFixed(1)}%`;
}

/**
 * Overrides browser `hhea` metrics with `OS/2` win metrics so vertical placement matches libass.
 * Returns `{}` for families without exported win metrics.
 */
export function fontFaceDescriptors(family: string): FontFaceDescriptors {
  const entry = FONT_METRICS[family];
  if (
    !entry ||
    typeof entry.units_per_em !== "number" ||
    entry.units_per_em <= 0 ||
    typeof entry.win_ascent !== "number" ||
    typeof entry.win_descent !== "number"
  ) {
    return {};
  }
  return {
    ascentOverride: pct(entry.win_ascent, entry.units_per_em),
    descentOverride: pct(entry.win_descent, entry.units_per_em),
    lineGapOverride: "0%",
  };
}

export function ensureFontLoaded(family: string, fileUrl: string): Promise<void> {
  if (!family || !fileUrl) return Promise.resolve();
  const existing = loadedFonts.get(family);
  if (existing) return existing;
  if (typeof FontFace === "undefined" || typeof document === "undefined" || !("fonts" in document)) {
    const p = Promise.resolve();
    loadedFonts.set(family, p);
    return p;
  }
  const p = (async () => {
    try {
      const face = new FontFace(family, `url(${fileUrl})`, fontFaceDescriptors(family));
      const loaded = await face.load();
      document.fonts.add(loaded);
    } catch {
      // Ignore font load errors in preview; browser falls back to system font.
    }
  })();
  loadedFonts.set(family, p);
  return p;
}
