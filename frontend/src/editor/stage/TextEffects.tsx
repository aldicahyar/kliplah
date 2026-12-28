import type { CSSProperties, ReactNode } from "react";
import type { PreviewGlowStyle, PreviewShadowStyle, TextEffectStyle } from "../../lib/clipPreview";
import { useOutputCanvas } from "../CanvasContext";
import { DEFAULT_CANVAS, type OutputCanvas } from "../canvas";
import { shadowOffset } from "../emphasis";
import { blurSigmaPx, glowSpread } from "../textGlow";
import { shadowFilter } from "./textOverlayStyle";

type CopyVars = Record<"--copy-color" | "--copy-outline" | "--copy-spread", string>;

export interface TextCopySpec {
  kind: "shade" | "glow";
  opacity: number;
  filter: string;
  transform: string | undefined;
  vars: CopyVars;
}

const pxToCqh = (px: number, outputCanvas: OutputCanvas): string =>
  `${((px / outputCanvas.height) * 100).toFixed(4)}cqh`;

/** Pulls the effect fields shared by `TextEffects` and `AnimatedTextOverlay` from a preview style. */
export function toTextEffectStyle(region: {
  shadow: PreviewShadowStyle | null;
  glow: PreviewGlowStyle | null;
  assOutlinePx: number;
}): TextEffectStyle {
  return {
    shadow: region.shadow,
    glow: region.glow,
    assOutlinePx: region.assOutlinePx,
  };
}

/** Blurred silhouette copies in draw order: soft shadow first, then glow. */
export function textCopySpecs(
  effects: TextEffectStyle | null,
  outputCanvas: OutputCanvas = DEFAULT_CANVAS,
): TextCopySpec[] {
  if (!effects) return [];
  const outline = pxToCqh(effects.assOutlinePx, outputCanvas);
  const copies: TextCopySpec[] = [];
  const { shadow, glow } = effects;
  if (shadow && shadow.softness > 0) {
    const offset = shadowOffset(shadow.distance);
    const offsetCqh = pxToCqh(offset, outputCanvas);
    copies.push({
      kind: "shade",
      opacity: shadow.opacity,
      filter: `blur(${pxToCqh(blurSigmaPx(shadow.softness), outputCanvas)})`,
      transform: offset > 0 ? `translate(${offsetCqh}, ${offsetCqh})` : undefined,
      vars: {
        "--copy-color": shadow.color,
        "--copy-outline": outline,
        "--copy-spread": "0cqh",
      },
    });
  }
  if (glow) {
    copies.push({
      kind: "glow",
      opacity: glow.strength,
      filter: `blur(${pxToCqh(blurSigmaPx(glow.size), outputCanvas)})`,
      transform: undefined,
      vars: {
        "--copy-color": glow.color,
        "--copy-outline": outline,
        "--copy-spread": pxToCqh(glowSpread(glow.size), outputCanvas),
      },
    });
  }
  return copies;
}

export function hasAnyTextEffect(
  effects: TextEffectStyle | null,
  outputCanvas: OutputCanvas = DEFAULT_CANVAS,
): boolean {
  return (
    textCopySpecs(effects, outputCanvas).length > 0 ||
    shadowFilter(effects?.shadow ?? null, outputCanvas) !== undefined
  );
}

export interface TextEffectsProps {
  effects: TextEffectStyle | null;
  /** Lay the text out as a block (captions) instead of inline (hook). */
  block?: boolean;
  children: ReactNode;
}

/**
 * Draws soft shadows and glow as blurred DOM copies behind the text, and hard shadows via `drop-shadow`
 * (avoiding overlapping translucent `text-shadow` layers). With no active effects, returns `children` unchanged.
 */
export function TextEffects({ effects, block = false, children }: TextEffectsProps) {
  const outputCanvas = useOutputCanvas();
  const copies = textCopySpecs(effects, outputCanvas);
  const hardFilter = shadowFilter(effects?.shadow ?? null, outputCanvas);
  if (copies.length === 0 && !hardFilter) return <>{children}</>;

  const display = block ? "block" : "inline-block";
  if (copies.length === 0) {
    return (
      <span data-text-shadow="" style={{ display, filter: hardFilter }}>
        {children}
      </span>
    );
  }

  return (
    <span style={{ position: "relative", display, isolation: "isolate" }}>
      {copies.map((copy) => {
        const style: CSSProperties & CopyVars = {
          position: "absolute",
          inset: 0,
          pointerEvents: "none",
          opacity: copy.opacity,
          filter: copy.filter,
          transform: copy.transform,
          ...copy.vars,
        };
        return (
          <span
            key={copy.kind}
            aria-hidden="true"
            data-text-copy={copy.kind}
            className="editor-text-copy"
            style={style}
          >
            {children}
          </span>
        );
      })}
      {/* `position: relative` keeps the text above the absolutely placed blurred copies. */}
      <span
        data-text-shadow={hardFilter ? "" : undefined}
        style={{ position: "relative", display, filter: hardFilter }}
      >
        {children}
      </span>
    </span>
  );
}
