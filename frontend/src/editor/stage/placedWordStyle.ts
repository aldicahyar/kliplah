import type { CSSProperties } from "react";
import { assSizeToCqh } from "../../lib/clipPreview";
import type { OutputCanvas } from "../canvas";
import { fontMetrics } from "../captionLayout";
import type { PlacedWord } from "../emphasis";

export const pxToCqh = (px: number, outputCanvas: OutputCanvas) => (px / outputCanvas.height) * 100;

/** Center of a word or box inside the caption block, whose text rows start `topPx` below its top. */
export function wordCenter(
  word: Pick<PlacedWord, "cx" | "cy">,
  topPx: number,
  outputCanvas: OutputCanvas,
): Pick<CSSProperties, "left" | "top"> {
  return {
    left: `calc(50% + ${pxToCqh(word.cx - outputCanvas.width / 2, outputCanvas).toFixed(4)}cqh)`,
    top: `${pxToCqh(topPx + word.cy, outputCanvas).toFixed(4)}cqh`,
  };
}

/** Size and family of a placed word; second-font words convert matched ASS size directly to cqh. */
export function wordFontStyle(word: PlacedWord, outputCanvas: OutputCanvas): CSSProperties {
  if (!word.font) return { fontSize: `${word.scale}em` };
  const emScale = fontMetrics(word.font.family).ass_em_scale;
  return {
    fontFamily: word.font.family,
    fontSize: `${assSizeToCqh(word.font.size, emScale, outputCanvas) * word.scale}cqh`,
  };
}

/** Style of an emphasized word; it grows by font size, as in the render, so its outline keeps its width. */
export function emphasizedWordStyle(
  color: string,
  onBox: boolean,
): CSSProperties & { "--copy-outline"?: string } {
  return {
    color,
    zIndex: 1,
    // On a highlight box the word has no outline, like text on a filled line box.
    ...(onBox ? { textShadow: "none", "--copy-outline": "0cqh" } : {}),
  };
}
