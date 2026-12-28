import type { CSSProperties } from "react";
import { useOutputCanvas } from "../CanvasContext";
import { lineHeight } from "../captionLayout";
import {
  ANIMATED_ORIGINAL_OFFSET_ROWS,
  ORIGINAL_FONT_SCALE,
  originalRows,
} from "../textBox";

interface OriginalCaptionProps {
  text: string;
  fontFamily: string;
  /** Font size of the main text on the canvas. */
  captionSize: number;
  boxed: boolean;
  animated: boolean;
}

/** Smaller original text above a caption, placed like the render. */
export function OriginalCaption({ text, fontFamily, captionSize, boxed, animated }: OriginalCaptionProps) {
  const outputCanvas = useOutputCanvas();
  const cqh = (px: number) => `${(px / outputCanvas.height) * 100}cqh`;
  const original = originalRows(text, fontFamily, captionSize, outputCanvas);
  // Without a box libass wraps and stacks the rows itself: one font size each, without the line gap of the
  // font. The balanced wrapping of the browser is closer to that than `originalRows`, which boxes need.
  const rowHeight = cqh(boxed ? original.lineHeightPx : original.size);
  // The render pins the rows above the main text of an animated caption, so they must not push that text away.
  const pinnedAbove: CSSProperties =
    animated && !boxed
      ? {
          position: "absolute",
          left: 0,
          right: 0,
          bottom: `calc(100% + ${cqh((ANIMATED_ORIGINAL_OFFSET_ROWS - 0.5) * lineHeight(fontFamily, captionSize))})`,
        }
      : {};
  return (
    <div
      className="editor-caption-original"
      style={{
        fontSize: `${ORIGINAL_FONT_SCALE}em`,
        lineHeight: rowHeight,
        whiteSpace: boxed ? "nowrap" : undefined,
        ...pinnedAbove,
      }}
    >
      {boxed
        ? original.rows.map((row, i) => (
            <div key={i} style={{ height: rowHeight }}>
              {row}
            </div>
          ))
        : text}
    </div>
  );
}
