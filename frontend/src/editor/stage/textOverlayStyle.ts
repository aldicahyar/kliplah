import type { CSSProperties } from "react";
import {
  assLineHeightCqh,
  assSizeToCqh,
  buildHookTextShadow,
  type EffectiveHookPreviewStyle,
  type EffectivePreviewStyle,
  type PreviewAnchor,
  type PreviewBoxStyle,
} from "../../lib/clipPreview";
import type { Overlay } from "../../lib/overlayEdit";

export const LABEL_DEFAULT_SIZE = 56;
const LABEL_DEFAULT_COLOR = "#FFFFFF";
const LABEL_DEFAULT_BOX_COLOR = "#000000";
const LABEL_DEFAULT_BOX_OPACITY = 0.6;
const LABEL_DEFAULT_BOX_PADDING = 16;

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

export function boxPaddingXPx(box: PreviewBoxStyle): number {
  return Math.max(4, Math.round(box.padding * 0.6));
}

export function boxOverlayStyle(box: PreviewBoxStyle): Record<string, string> {
  const hex = box.color.replace("#", "");
  const r = Number.parseInt(hex.slice(0, 2), 16) || 0;
  const g = Number.parseInt(hex.slice(2, 4), 16) || 0;
  const b = Number.parseInt(hex.slice(4, 6), 16) || 0;
  return {
    backgroundColor: `rgba(${r}, ${g}, ${b}, ${box.opacity})`,
    padding: `${Math.max(2, Math.round(box.padding * 0.35))}px ${boxPaddingXPx(box)}px`,
  };
}

/** The render draws the box around the text, not across the caption area it is centred in. */
export function subtitleBoxStyle(box: PreviewBoxStyle): CSSProperties {
  return box.enabled
    ? { ...boxOverlayStyle(box), width: "fit-content", marginInline: "auto" }
    : {};
}

/** An animated box must move with its text; while typing it stays on the group around the input. */
export function boxPlacement(
  boxEnabled: boolean,
  hasAnim: boolean,
  isEditing: boolean,
): { outer: boolean; inner: boolean } {
  const inner = boxEnabled && hasAnim && !isEditing;
  return { outer: boxEnabled && !inner, inner };
}

export function hookTextStyle(hook: EffectiveHookPreviewStyle, fontFamily: string): CSSProperties {
  return {
    fontSize: `${hook.fontPct}cqh`,
    lineHeight: `${hook.lineHeightPct}cqh`,
    fontFamily,
    whiteSpace: "pre-line",
    maxWidth: "none",
    color: hook.color,
    textShadow: buildHookTextShadow(hook.outlineColor, hook.outlineWidthPx),
  };
}

export function subtitleTextStyle(preview: EffectivePreviewStyle): CSSProperties {
  const { subtitle, fontFamily } = preview;
  return {
    fontFamily,
    ...subtitleBoxStyle(subtitle.box),
    color: subtitle.color,
    fontSize: `${subtitle.fontPct}cqh`,
    lineHeight: `${subtitle.lineHeightPct}cqh`,
    textTransform: subtitle.uppercase ? "uppercase" : undefined,
    textShadow: buildHookTextShadow(subtitle.outlineColor, subtitle.outlineWidthPx),
  };
}

export function labelSize(overlay: Overlay): number {
  return typeof overlay.style?.size === "number" ? overlay.style.size : LABEL_DEFAULT_SIZE;
}

export function labelTextStyle(
  overlay: Overlay,
  fontFamily: string,
  emScale: number,
): CSSProperties {
  const size = labelSize(overlay);
  return {
    fontSize: `${assSizeToCqh(size, emScale)}cqh`,
    lineHeight: `${assLineHeightCqh(size)}cqh`,
    color: typeof overlay.style?.color === "string" ? overlay.style.color : LABEL_DEFAULT_COLOR,
    fontFamily,
  };
}

export function labelBox(overlay: Overlay): PreviewBoxStyle | null {
  const box = overlay.style?.box;
  if (!box?.enabled) return null;
  return {
    enabled: true,
    color: typeof box.color === "string" ? box.color : LABEL_DEFAULT_BOX_COLOR,
    opacity: typeof box.opacity === "number" ? box.opacity : LABEL_DEFAULT_BOX_OPACITY,
    padding: typeof box.padding === "number" ? box.padding : LABEL_DEFAULT_BOX_PADDING,
  };
}

export function labelBoxStyle(overlay: Overlay): Record<string, string> | null {
  const box = labelBox(overlay);
  return box && boxOverlayStyle(box);
}
