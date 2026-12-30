import type { CSSProperties } from "react";
import { DEFAULT_CANVAS, type OutputCanvas } from "./canvas";
import { formatSecComma, formatZoomScale } from "./effectUi";
import {
  TABLE,
  TRANSITION_DEFAULT_DURATION,
  TRANSITION_LABELS,
  ZOOM_MOTION_LABELS,
  videoEffectState,
  zoomBlockScale,
  zoomWindow,
  type SegmentWithTransitionLike,
  type TransitionType,
  type VideoEffectState,
  type ZoomEffect,
  type ZoomMotion,
} from "./videoEffects";

export type EffectPreviewTarget =
  | { kind: "zoom"; motion: ZoomMotion }
  | { kind: "transition"; type: TransitionType };

export interface EffectPreviewMeta {
  subLabel: string;
  stillScale: number;
  stillColor: string | null;
  stillAlpha: number;
  stillBlur: number;
  stillGlitch: number;
  badgeMeta: string;
}

export interface EffectPreviewSample extends VideoEffectState {
  secondShot: boolean;
  progress: number;
}

export interface PreviewStageFx {
  wrapStyle: CSSProperties | undefined;
  filter: string | undefined;
  colorStyle: CSSProperties | null;
  glitch: number;
  secondShot: boolean;
  badgeText: string;
  badgeMeta: string;
  progress: number;
}

export const PREVIEW_ZOOM_CYCLE_S = 2.6;
export const PREVIEW_TRANS_CYCLE_S = 1.6;
export const PREVIEW_SECOND_SHOT_TRANSFORM = "translate(-10%, -2%) scale(1.22)";

const PREVIEW_ZOOM_START_S = 0.25;
const PREVIEW_ZOOM_LEN_S = 1.9;
const PREVIEW_TRANS_JOIN_S = 0.8;
const PREVIEW_CENTER = 0.5;
const PREVIEW_BADGE_PREFIX = "Pratinjau sementara";
const PREVIEW_ZOOM_SCALE = TABLE.zoom.default_scale;
export const GLITCH_SHIFT_MAX_PX = TABLE.transition.glitch.shift_px;
export const GLITCH_WAVE_FREQ_RAD_S = 85;
export const GLITCH_SATURATE_GAIN = 0.45;
export const GLITCH_CONTRAST_GAIN = 0.2;
export const GLITCH_OVERSCAN_SCALE = 1.1;
const GLITCH_STILL_SHIFT_FRAC = 0.5;
const STILL_DIP_ALPHA = 0.55;
const STILL_FLASH_ALPHA = 0.65;
const STILL_DOUBLE_FLASH_ALPHA = 0.5;
const STILL_DIP_SNAP_ALPHA = 0.72;
const STILL_PEAK_FRAC = 0.65;
const STILL_GLITCH_INTENSITY = 0.75;
const STILL_GLITCH_ALPHA_FRAC = 0.5;
const STILL_SMOOTH_SCALE = 1.24;
const STILL_SLOW_SCALE = 1.18;
const STILL_BREATHE_SCALE = 1.16;
const STILL_PULSE_SCALE = 1.24;

const DEFAULT_ZOOM_SCALE_TEXT = formatZoomScale(PREVIEW_ZOOM_SCALE);
const BASE_SCALE_TEXT = formatZoomScale(1);
const CRASH_STILL_SCALE = Math.min(
  TABLE.zoom.scale_max,
  1 + (PREVIEW_ZOOM_SCALE - 1) * TABLE.zoom.crash.overshoot,
);

function formatOneDecComma(value: number): string {
  return value.toFixed(1).replace(".", ",");
}

function makeZoomMeta(subLabel: string, stillScale: number): EffectPreviewMeta {
  return {
    subLabel,
    stillScale,
    stillColor: null,
    stillAlpha: 0,
    stillBlur: 0,
    stillGlitch: 0,
    badgeMeta: subLabel,
  };
}

function formatTransitionDurationLabel(type: TransitionType): string {
  return `${formatSecComma(TRANSITION_DEFAULT_DURATION[type])} dtk`;
}

function makeTransitionMeta(
  type: TransitionType,
  overrides: Partial<Omit<EffectPreviewMeta, "subLabel" | "badgeMeta">> = {},
): EffectPreviewMeta {
  const label = formatTransitionDurationLabel(type);
  return {
    subLabel: label,
    stillScale: overrides.stillScale ?? 1,
    stillColor: overrides.stillColor ?? null,
    stillAlpha: overrides.stillAlpha ?? 0,
    stillBlur: overrides.stillBlur ?? 0,
    stillGlitch: overrides.stillGlitch ?? 0,
    badgeMeta: label,
  };
}

export const ZOOM_PREVIEW_META: Record<ZoomMotion, EffectPreviewMeta> = {
  instant: makeZoomMeta(`lompat ${DEFAULT_ZOOM_SCALE_TEXT}×`, PREVIEW_ZOOM_SCALE),
  smooth: makeZoomMeta(`ramp ${formatSecComma(TABLE.zoom.smooth_ramp)} dtk`, STILL_SMOOTH_SCALE),
  slow: makeZoomMeta(`sine ${formatOneDecComma(TABLE.zoom.default_len)} dtk`, STILL_SLOW_SCALE),
  zoom_out: makeZoomMeta(`${DEFAULT_ZOOM_SCALE_TEXT}× → ${BASE_SCALE_TEXT}×`, PREVIEW_ZOOM_SCALE),
  breathe: makeZoomMeta("naik-turun sine", STILL_BREATHE_SCALE),
  crash: makeZoomMeta(`ramp ${formatSecComma(TABLE.zoom.crash.ramp_in)} dtk`, CRASH_STILL_SCALE),
  pulse: makeZoomMeta("cepat → surut", STILL_PULSE_SCALE),
};

export const TRANSITION_PREVIEW_META: Record<TransitionType, EffectPreviewMeta> = {
  dip_black: makeTransitionMeta("dip_black", {
    stillColor: TABLE.transition.colors.dip_black,
    stillAlpha: STILL_DIP_ALPHA,
  }),
  dip_white: makeTransitionMeta("dip_white", {
    stillColor: TABLE.transition.colors.dip_white,
    stillAlpha: STILL_DIP_ALPHA,
  }),
  flash: makeTransitionMeta("flash", {
    stillColor: TABLE.transition.colors.flash,
    stillAlpha: STILL_FLASH_ALPHA,
  }),
  zoom_through: makeTransitionMeta("zoom_through", {
    stillScale: TABLE.transition.zoom_through_scale,
  }),
  flash_zoom: makeTransitionMeta("flash_zoom", {
    stillScale: TABLE.transition.zoom_through_scale,
    stillColor: TABLE.transition.colors.flash_zoom,
    stillAlpha: TABLE.transition.flash_zoom_alpha_peak * STILL_PEAK_FRAC,
  }),
  double_flash: makeTransitionMeta("double_flash", {
    stillColor: TABLE.transition.colors.double_flash,
    stillAlpha: STILL_DOUBLE_FLASH_ALPHA,
  }),
  warm_flash: makeTransitionMeta("warm_flash", {
    stillColor: TABLE.transition.colors.warm_flash,
    stillAlpha: TABLE.transition.warm_flash_alpha_peak * STILL_PEAK_FRAC,
  }),
  dip_snap: makeTransitionMeta("dip_snap", {
    stillColor: TABLE.transition.colors.dip_snap,
    stillAlpha: STILL_DIP_SNAP_ALPHA,
  }),
  blur_through: makeTransitionMeta("blur_through", {
    stillScale: TABLE.transition.blur_through.scale_max,
    stillBlur: TABLE.transition.blur_through.blur_max_px * STILL_PEAK_FRAC,
  }),
  glitch: makeTransitionMeta("glitch", {
    stillColor: TABLE.transition.colors.glitch,
    stillAlpha: TABLE.transition.glitch.flash_alpha * STILL_GLITCH_ALPHA_FRAC,
    stillGlitch: STILL_GLITCH_INTENSITY,
  }),
};

function wrapCycleTime(elapsedS: number, cycleS: number): number {
  return ((elapsedS % cycleS) + cycleS) % cycleS;
}

function getPreviewMeta(target: EffectPreviewTarget): EffectPreviewMeta {
  return target.kind === "zoom"
    ? ZOOM_PREVIEW_META[target.motion]
    : TRANSITION_PREVIEW_META[target.type];
}

function getPreviewLabel(target: EffectPreviewTarget): string {
  return target.kind === "zoom"
    ? ZOOM_MOTION_LABELS[target.motion]
    : TRANSITION_LABELS[target.type];
}

function evaluateReducedMotionPreview(
  target: EffectPreviewTarget,
  outputCanvas: OutputCanvas,
): EffectPreviewSample {
  const meta = getPreviewMeta(target);
  const [x0, y0] = zoomWindow(meta.stillScale, PREVIEW_CENTER, PREVIEW_CENTER, outputCanvas);
  return {
    scale: meta.stillScale,
    x0,
    y0,
    color: meta.stillColor,
    alpha: meta.stillAlpha,
    blur: meta.stillBlur,
    glitch: meta.stillGlitch,
    secondShot: false,
    progress: 0,
  };
}

function evaluateZoomPreview(
  motion: ZoomMotion,
  elapsedS: number,
  outputCanvas: OutputCanvas,
): EffectPreviewSample {
  const t = wrapCycleTime(elapsedS, PREVIEW_ZOOM_CYCLE_S);
  const effect: ZoomEffect = {
    id: "preview-zoom",
    type: "zoom",
    start: PREVIEW_ZOOM_START_S,
    end: PREVIEW_ZOOM_START_S + PREVIEW_ZOOM_LEN_S,
    scale: PREVIEW_ZOOM_SCALE,
    x: PREVIEW_CENTER,
    y: PREVIEW_CENTER,
    motion,
  };
  const scale = zoomBlockScale(effect, t);
  const [x0, y0] = zoomWindow(scale, PREVIEW_CENTER, PREVIEW_CENTER, outputCanvas);
  return {
    scale,
    x0,
    y0,
    color: null,
    alpha: 0,
    blur: 0,
    glitch: 0,
    secondShot: false,
    progress: t / PREVIEW_ZOOM_CYCLE_S,
  };
}

function evaluateTransitionPreview(
  type: TransitionType,
  elapsedS: number,
  outputCanvas: OutputCanvas,
): EffectPreviewSample {
  const t = wrapCycleTime(elapsedS, PREVIEW_TRANS_CYCLE_S);
  const segments: SegmentWithTransitionLike[] = [
    { start: 0, end: PREVIEW_TRANS_JOIN_S },
    {
      start: PREVIEW_TRANS_JOIN_S,
      end: PREVIEW_TRANS_CYCLE_S,
      transition: { type, duration: TRANSITION_DEFAULT_DURATION[type] },
    },
  ];
  const state = videoEffectState(t, [], segments, outputCanvas);
  return {
    ...state,
    secondShot: t >= PREVIEW_TRANS_JOIN_S,
    progress: t / PREVIEW_TRANS_CYCLE_S,
  };
}

export function evaluateEffectPreview(
  target: EffectPreviewTarget,
  elapsedS: number,
  outputCanvas: OutputCanvas = DEFAULT_CANVAS,
  reducedMotion = false,
): EffectPreviewSample {
  if (reducedMotion) {
    return evaluateReducedMotionPreview(target, outputCanvas);
  }
  if (target.kind === "zoom") {
    return evaluateZoomPreview(target.motion, elapsedS, outputCanvas);
  }
  return evaluateTransitionPreview(target.type, elapsedS, outputCanvas);
}

export function computeGlitchShiftPx(
  glitch: number,
  elapsedS: number,
  reducedMotion = false,
): number {
  if (glitch <= 0) return 0;
  if (reducedMotion) {
    return Math.round(glitch * GLITCH_SHIFT_MAX_PX * GLITCH_STILL_SHIFT_FRAC);
  }
  return Math.round(Math.sin(elapsedS * GLITCH_WAVE_FREQ_RAD_S) * glitch * GLITCH_SHIFT_MAX_PX);
}

export function composeVideoFxFilter(blur: number, glitch: number): string | undefined {
  const parts: string[] = [];
  if (blur > 0) {
    parts.push(`blur(${blur.toFixed(2)}px)`);
  }
  if (glitch > 0) {
    const saturate = 1 + glitch * GLITCH_SATURATE_GAIN;
    const contrast = 1 + glitch * GLITCH_CONTRAST_GAIN;
    parts.push(`saturate(${saturate.toFixed(2)}) contrast(${contrast.toFixed(2)})`);
  }
  return parts.length > 0 ? parts.join(" ") : undefined;
}

export function computePreviewStageFx(
  target: EffectPreviewTarget,
  elapsedS: number,
  outputCanvas: OutputCanvas = DEFAULT_CANVAS,
  reducedMotion = false,
): PreviewStageFx {
  const sample = evaluateEffectPreview(target, elapsedS, outputCanvas, reducedMotion);
  const meta = getPreviewMeta(target);
  const shiftPx = computeGlitchShiftPx(sample.glitch, elapsedS, reducedMotion);

  const transforms: string[] = [];
  if (shiftPx !== 0) {
    transforms.push(`translateX(${shiftPx}px)`);
    transforms.push(`scale(${GLITCH_OVERSCAN_SCALE})`);
  }
  if (sample.scale > 1) {
    transforms.push(`scale(${Number(sample.scale.toFixed(5))})`);
  }
  if (sample.secondShot) {
    transforms.push(PREVIEW_SECOND_SHOT_TRANSFORM);
  }

  const wrapStyle: CSSProperties | undefined =
    transforms.length > 0
      ? {
          transformOrigin: "50% 50%",
          transform: transforms.join(" "),
          willChange: "transform",
        }
      : undefined;

  const colorStyle: CSSProperties | null =
    sample.alpha > 0 && sample.color
      ? { backgroundColor: sample.color, opacity: sample.alpha }
      : null;

  return {
    wrapStyle,
    filter: composeVideoFxFilter(sample.blur, sample.glitch),
    colorStyle,
    glitch: sample.glitch,
    secondShot: sample.secondShot,
    badgeText: `${PREVIEW_BADGE_PREFIX} · ${getPreviewLabel(target)}`,
    badgeMeta: meta.badgeMeta,
    progress: sample.progress,
  };
}

export function effectPreviewKey(target: EffectPreviewTarget): string {
  return target.kind === "zoom" ? `zoom:${target.motion}` : `transition:${target.type}`;
}
