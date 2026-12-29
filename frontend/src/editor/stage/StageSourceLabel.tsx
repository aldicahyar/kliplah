import { useMemo, type KeyboardEvent, type ReactNode } from "react";
import { assSizeToCqh } from "../../lib/clipPreview";
import { usePreviewFonts } from "../../lib/usePreviewFonts";
import { useOutputCanvas } from "../CanvasContext";
import { fontMetrics } from "../captionLayout";
import {
  sourceLabelDisplayText,
  sourceLabelLayout,
  sourceLabelWindow,
  type SourceLabelStyle,
} from "../sourceLabel";
import { TextBoxLayer } from "./TextBoxLayer";
import { shadowFilter } from "./textOverlayStyle";

export interface StageSourceLabelProps {
  text: string;
  style: SourceLabelStyle;
  outTime: number;
  durationS: number;
  /** Only on the editor stage; elsewhere the label is a plain picture. */
  interactive?: {
    selected: boolean;
    onKeyDown: (e: KeyboardEvent<HTMLElement>) => void;
    handles: ReactNode;
  };
}

/** The source label as the renderer draws it, or nothing when it is empty or outside its time. */
export function StageSourceLabel({ text, style, outTime, durationS, interactive }: StageSourceLabelProps) {
  const canvas = useOutputCanvas();
  const shown = sourceLabelDisplayText(text);
  usePreviewFonts([shown ? style.fontFamily : null]);
  const layout = useMemo(() => sourceLabelLayout(shown, style, canvas), [shown, style, canvas]);
  const boxRects = useMemo(() => [{ ...layout.rect, x: 0, y: 0 }], [layout]);
  const { start } = sourceLabelWindow(style.timing, durationS);
  if (!shown || outTime < start) return null;

  const { rect, size, padH } = layout;
  const cqh = (px: number) => `${(px / canvas.height) * 100}cqh`;
  return (
    <div
      className={`stage-source-label editor-stage-el${interactive?.selected ? " is-selected" : ""}`}
      style={{
        left: `${(rect.x / canvas.width) * 100}%`,
        top: `${(rect.y / canvas.height) * 100}%`,
        width: `${(rect.w / canvas.width) * 100}%`,
        height: `${(rect.h / canvas.height) * 100}%`,
      }}
      {...(interactive
        ? {
            "data-stage-key": "source",
            role: "group",
            "aria-label": "Label sumber",
            tabIndex: 0,
            onKeyDown: interactive.onKeyDown,
          }
        : {})}
    >
      <TextBoxLayer rects={boxRects} box={style.box} local />
      <span
        className="stage-source-label-text"
        style={{
          left: cqh(padH),
          fontFamily: style.fontFamily,
          fontSize: `${assSizeToCqh(size, fontMetrics(style.fontFamily).ass_em_scale, canvas)}cqh`,
          lineHeight: cqh(rect.h),
          color: style.color,
          opacity: style.opacity,
          filter: shadowFilter(style.shadow, canvas),
        }}
      >
        {shown}
      </span>
      {interactive?.selected ? interactive.handles : null}
    </div>
  );
}
