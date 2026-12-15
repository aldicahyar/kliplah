import table from "../../../shared/color_filters.json";

export const FILTER_KEYS = ["brightness", "contrast", "saturation", "temperature"] as const;
export type FilterKey = (typeof FILTER_KEYS)[number];

export type ColorValues = {
  brightness: number;
  contrast: number;
  saturation: number;
  temperature: number;
};

export type SegmentColor =
  | null
  | { mode: "none" }
  | ({ mode: "custom" } & ColorValues);

export interface ColorPreset {
  id: string;
  label: string;
  values: ColorValues;
}

export const PRESETS: ReadonlyArray<ColorPreset> = table.presets as ReadonlyArray<ColorPreset>;
export const FILTER_RANGE: readonly [number, number] = [table.range[0], table.range[1]];
export const FILTER_STEP: number = table.step;

export const NEUTRAL: ColorValues = {
  brightness: 0,
  contrast: 0,
  saturation: 0,
  temperature: 0,
};

const KR = 0.2126;
const KG = 0.7152;
const KB = 0.0722;

const M_YUV_FROM_RGB: readonly [readonly [number, number, number], readonly [number, number, number], readonly [number, number, number]] = [
  [KR, KG, KB],
  [-KR / (2 * (1 - KB)), -KG / (2 * (1 - KB)), 0.5],
  [0.5, -KG / (2 * (1 - KR)), -KB / (2 * (1 - KR))],
];

const M_RGB_FROM_YUV: readonly [readonly [number, number, number], readonly [number, number, number], readonly [number, number, number]] = [
  [1, 0, 2 * (1 - KR)],
  [1, (-2 * KB * (1 - KB)) / KG, (-2 * KR * (1 - KR)) / KG],
  [1, 2 * (1 - KB), 0],
];

function clampInt(raw: unknown): number {
  if (typeof raw !== "number" || !Number.isFinite(raw)) return 0;
  return Math.max(FILTER_RANGE[0], Math.min(FILTER_RANGE[1], Math.round(raw)));
}

export function isNeutral(v: ColorValues | null | undefined): boolean {
  if (!v) return true;
  return (
    v.brightness === 0 &&
    v.contrast === 0 &&
    v.saturation === 0 &&
    v.temperature === 0
  );
}

export function resolveFilter(
  seg: SegmentColor | undefined,
  clip: ColorValues,
): ColorValues | null {
  let resolved: ColorValues;
  if (!seg) {
    resolved = clip;
  } else if (seg.mode === "none") {
    return null;
  } else {
    resolved = {
      brightness: seg.brightness,
      contrast: seg.contrast,
      saturation: seg.saturation,
      temperature: seg.temperature,
    };
  }
  return isNeutral(resolved) ? null : resolved;
}

export function colorMatrix(v: ColorValues): number[] {
  const b = v.brightness / 100;
  const c = v.contrast / 100;
  const s = v.saturation / 100;
  const t = v.temperature / 100;

  const scaleY = 1 + table.constants.k_contrast * c;
  const offY = -0.5 * table.constants.k_contrast * c + table.constants.k_brightness * b;
  const scaleUV = 1 + s;
  const offU = -table.constants.k_temperature * t;
  const offV = table.constants.k_temperature * t;

  const diag = [scaleY, scaleUV, scaleUV];
  const mat: number[][] = [
    [0, 0, 0],
    [0, 0, 0],
    [0, 0, 0],
  ];
  for (let r = 0; r < 3; r += 1) {
    for (let col = 0; col < 3; col += 1) {
      let sum = 0;
      for (let k = 0; k < 3; k += 1) {
        sum += M_RGB_FROM_YUV[r][k] * diag[k] * M_YUV_FROM_RGB[k][col];
      }
      mat[r][col] = sum;
    }
  }

  const offs = [offY, offU, offV];
  const trans = [0, 0, 0];
  for (let r = 0; r < 3; r += 1) {
    trans[r] =
      M_RGB_FROM_YUV[r][0] * offs[0] +
      M_RGB_FROM_YUV[r][1] * offs[1] +
      M_RGB_FROM_YUV[r][2] * offs[2];
  }

  return [
    mat[0][0], mat[0][1], mat[0][2], 0, trans[0],
    mat[1][0], mat[1][1], mat[1][2], 0, trans[1],
    mat[2][0], mat[2][1], mat[2][2], 0, trans[2],
    0, 0, 0, 1, 0,
  ];
}

export function applyMatrix(
  rgb: [number, number, number],
  m: number[],
): [number, number, number] {
  const rn = rgb[0] / 255;
  const gn = rgb[1] / 255;
  const bn = rgb[2] / 255;
  const clamp255 = (val: number) => Math.max(0, Math.min(255, Math.round(val * 255)));
  const rOut = m[0] * rn + m[1] * gn + m[2] * bn + m[4];
  const gOut = m[5] * rn + m[6] * gn + m[7] * bn + m[9];
  const bOut = m[10] * rn + m[11] * gn + m[12] * bn + m[14];
  return [clamp255(rOut), clamp255(gOut), clamp255(bOut)];
}

export function matchPreset(v: ColorValues): string | null {
  for (const p of PRESETS) {
    if (
      p.values.brightness === v.brightness &&
      p.values.contrast === v.contrast &&
      p.values.saturation === v.saturation &&
      p.values.temperature === v.temperature
    ) {
      return p.id;
    }
  }
  return null;
}

function isValidColorObject(raw: unknown): raw is Record<string, unknown> {
  return Boolean(raw && typeof raw === "object" && !Array.isArray(raw));
}

export function readClipFilter(
  style: Record<string, unknown>,
  fallbackStyle?: Record<string, unknown>,
): ColorValues {
  const raw = style?.color_filter;
  const src = isValidColorObject(raw)
    ? raw
    : isValidColorObject(fallbackStyle?.color_filter)
      ? fallbackStyle.color_filter
      : null;
  if (!src) {
    return { ...NEUTRAL };
  }
  return {
    brightness: clampInt(src.brightness),
    contrast: clampInt(src.contrast),
    saturation: clampInt(src.saturation),
    temperature: clampInt(src.temperature),
  };
}
