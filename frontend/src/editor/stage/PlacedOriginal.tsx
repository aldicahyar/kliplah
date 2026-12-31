import { useOutputCanvas } from "../CanvasContext";
import { ORIGINAL_FONT_SCALE, type OriginalRows } from "../textBox";
import { pxToCqh } from "./placedWordStyle";

/** Original text at the top of a caption block whose words are placed one by one. */
export function PlacedOriginal({ original }: { original: OriginalRows }) {
  const outputCanvas = useOutputCanvas();
  if (original.rows.length === 0) return null;
  return (
    <div
      className="editor-caption-original"
      style={{
        position: "absolute",
        left: "50%",
        top: 0,
        transform: "translateX(-50%)",
        fontSize: `${ORIGINAL_FONT_SCALE}em`,
        lineHeight: `${pxToCqh(original.lineHeightPx, outputCanvas)}cqh`,
      }}
    >
      {original.rows.map((text, i) => (
        <div key={i}>{text}</div>
      ))}
    </div>
  );
}
