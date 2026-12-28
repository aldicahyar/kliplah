import type { CSSProperties } from "react";
import {
  assLineHeightCqh,
  assSizeToCqh,
  buildHookTextShadow,
  type EffectiveHookPreviewStyle,
  type EffectivePreviewStyle,
  type PreviewAnchor,
  type PreviewBoxStyle,
  type PreviewShadowStyle,
} from "../../lib/clipPreview";
import type { Overlay } from "../../lib/overlayEdit";
import { DEFAULT_CANVAS, captionMaxWidth, type OutputCanvas } from "../canvas";
import { glueForLanguage, lineHeight } from "../captionLayout";
import { shadowOffset } from "../emphasis";
import {
  boxedWrappedRows,
  centeredBoxRects,
  type BoxRect,
} from "../textBox";

export const LABEL_DEFAULT_SIZE = 56;
const LABEL_DEFAULT_COLOR = "#FFFFFF";
const LABEL_DEFAULT_BOX_COLOR = "#000000";
const LABEL_DEFAULT_BOX_OPACITY = 0.6;
const LABEL_DEFAULT_BOX_PADDING = 16;
const LABEL_DEFAULT_BOX_RADIUS = 0;
const LABEL_DEFAULT_BOX_OUTLINE_WIDTH = 4;

export function anchorPositionStyle(anchor: PreviewAnchor, offsetPct: number): Record<string, string> {
  if (anchor === "top") return { top: `${offsetPct}%`, bottom: "auto" };
  if (anchor === "center") {
    return {
      top: `calc(50% + ${offsetPct.toFixed(3)}%)`,
      bottom: "auto",
      transform: "translateY(-50%)",
    };
  }
  return { bottom: `${offsetPct}%`, top: "auto" };
}

/** CSS filter of a hard text shadow, or undefined when off, softened, or zero-offset. */
export function shadowFilter(
  shadow: PreviewShadowStyle | null,
  outputCanvas: OutputCanvas = DEFAULT_CANVAS,
): string | undefined {
  if (!shadow || shadow.softness > 0) return undefined;
  const offsetPx = shadowOffset(shadow.distance);
  if (offsetPx <= 0) return undefined;
  const offset = `${((offsetPx / outputCanvas.height) * 100).toFixed(4)}cqh`;
  const alpha = Math.round(shadow.opacity * 255)
    .toString(16)
    .padStart(2, "0");
  return `drop-shadow(${offset} ${offset} 0 ${shadow.color}${alpha})`;
}

export function hookTextStyle(
  hook: EffectiveHookPreviewStyle,
  fontFamily: string,
  outputCanvas: OutputCanvas = DEFAULT_CANVAS,
): CSSProperties {
  const lhCqh = hook.box.enabled
    ? (lineHeight(fontFamily, hook.assSize) / outputCanvas.height) * 100
    : hook.lineHeightPct;
  return {
    fontSize: `${hook.fontPct}cqh`,
    lineHeight: `${lhCqh}cqh`,
    fontFamily,
    whiteSpace: "pre-line",
    maxWidth: "none",
    color: hook.color,
    textShadow:
      hook.outlineWidthPx > 0
        ? buildHookTextShadow(hook.outlineColor, hook.outlineWidthPx)
        : undefined,
  };
}

export function subtitleTextStyle(
  preview: EffectivePreviewStyle,
  outputCanvas: OutputCanvas = DEFAULT_CANVAS,
): CSSProperties {
  const { subtitle, fontFamily } = preview;
  const lhCqh = subtitle.box.enabled
    ? (lineHeight(fontFamily, subtitle.assSize) / outputCanvas.height) * 100
    : subtitle.lineHeightPct;
  return {
    fontFamily,
    color: subtitle.color,
    fontSize: `${subtitle.fontPct}cqh`,
    lineHeight: `${lhCqh}cqh`,
    textTransform: subtitle.uppercase ? "uppercase" : undefined,
    textShadow:
      subtitle.outlineWidthPx > 0
        ? buildHookTextShadow(subtitle.outlineColor, subtitle.outlineWidthPx)
        : undefined,
  };
}

export function labelSize(overlay: Overlay): number {
  return typeof overlay.style?.size === "number" ? overlay.style.size : LABEL_DEFAULT_SIZE;
}

export function labelTextStyle(
  overlay: Overlay,
  fontFamily: string,
  emScale: number,
  hasBox = labelBox(overlay) !== null,
  outputCanvas: OutputCanvas = DEFAULT_CANVAS,
): CSSProperties {
  const size = labelSize(overlay);
  const lhCqh = hasBox
    ? (lineHeight(fontFamily, size) / outputCanvas.height) * 100
    : assLineHeightCqh(size, outputCanvas);
  return {
    fontSize: `${assSizeToCqh(size, emScale, outputCanvas)}cqh`,
    lineHeight: `${lhCqh}cqh`,
    color: typeof overlay.style?.color === "string" ? overlay.style.color : LABEL_DEFAULT_COLOR,
    fontFamily,
    // Boxed rows are already explicit; the DOM must not wrap them again in the space right of the label's x.
    ...(hasBox ? { whiteSpace: "pre", maxWidth: "none", width: "max-content" } : {}),
  };
}

/** Label box defaults match backend ``label_box_style``: black 0.6, padding 16, sharp radius 0. */
export function labelBox(overlay: Overlay): PreviewBoxStyle | null {
  const raw = overlay.style?.box;
  if (raw && typeof raw === "object" && raw.enabled === false) return null;
  const box = raw && typeof raw === "object" ? raw : {};
  return {
    enabled: true,
    color: typeof box.color === "string" ? box.color : LABEL_DEFAULT_BOX_COLOR,
    opacity: typeof box.opacity === "number" ? box.opacity : LABEL_DEFAULT_BOX_OPACITY,
    padding: typeof box.padding === "number" ? box.padding : LABEL_DEFAULT_BOX_PADDING,
    radius: typeof box.radius === "number" ? box.radius : LABEL_DEFAULT_BOX_RADIUS,
    width: "text",
    filled: typeof box.filled === "boolean" ? box.filled : true,
    outlineWidth:
      typeof box.outline_width === "number" ? box.outline_width : LABEL_DEFAULT_BOX_OUTLINE_WIDTH,
  };
}

export interface LabelBoxRenderData {
  box: PreviewBoxStyle;
  wrappedText: string;
  rects: BoxRect[];
}

export function labelBoxData(
  overlay: Overlay,
  fontFamily: string,
  language: string | null,
  outputCanvas: OutputCanvas = DEFAULT_CANVAS,
): LabelBoxRenderData | null {
  const box = labelBox(overlay);
  const text = (overlay.text ?? "").trim();
  if (!box || !text) return null;
  const size = labelSize(overlay);
  const glue = glueForLanguage(language);
  const rows = boxedWrappedRows(
    text,
    fontFamily,
    size,
    language,
    captionMaxWidth(outputCanvas),
  ).map((r) => r.join(glue));
  const rowTexts = rows.length > 0 ? rows : [text];
  const rects = centeredBoxRects(
    rowTexts,
    fontFamily,
    size,
    outputCanvas.width / 2,
    outputCanvas.height / 2,
    box,
    "text",
    outputCanvas,
  );
  return {
    box,
    wrappedText: rowTexts.join("\n"),
    rects,
  };
}
