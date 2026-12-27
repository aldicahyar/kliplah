import textGlowTable from "../../../shared/text_glow.json";

export const GLOW_SPREAD_RATIO = textGlowTable.spread_ratio;
export const SIGMA_PER_BLUR = textGlowTable.sigma_per_blur;
export const GLOW_SIZE_MIN = textGlowTable.size_min;
export const GLOW_SIZE_MAX = textGlowTable.size_max;
export const SOFTNESS_MAX = textGlowTable.softness_max;

/** Integer silhouette expansion in canvas px for glow `size`, matching `glow_spread` in Python. */
export function glowSpread(size: number): number {
  return Math.round(size * GLOW_SPREAD_RATIO);
}

/** Gaussian sigma in canvas px corresponding to ASS `\blur` value. */
export function blurSigmaPx(blur: number): number {
  return blur * SIGMA_PER_BLUR;
}
