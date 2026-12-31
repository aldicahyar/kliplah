import { useMemo, type KeyboardEvent, type ReactNode } from "react";
import { assSizeToCqh } from "../../lib/clipPreview";
import { usePreviewFonts } from "../../lib/usePreviewFonts";
import { useOutputCanvas } from "../CanvasContext";
import { fontMetrics } from "../captionLayout";
import {
  isSourceLabelWindowHidden,
  sourceLabelDisplayText,
  sourceLabelLayout,
  sourceLabelWindow,
  type SourceLabelStyle,
} from "../sourceLabel";
import { typedCharCount } from "../textAnimation";
import { useReducedMotion } from "../useReducedMotion";
import { AnimatedTextOverlay } from "./AnimatedTextOverlay";
import { TextBoxLayer } from "./TextBoxLayer";
import { shadowFilter } from "./textOverlayStyle";

/** Summed part lengths can land a hair past the clip's end, where the last frame still shows the label. */
const END_TOLERANCE_S = 1e-4;

export interface StageSourceLabelProps {
  text: string;
  style: SourceLabelStyle;
  outTime: number;
  durationS: number;
  reducedMotion?: boolean;
  /** Only on the editor stage; elsewhere the label is a plain picture. */
  interactive?: {
    selected: boolean;
    onKeyDown: (e: KeyboardEvent<HTMLElement>) => void;
    handles: ReactNode;
  };
}

/** The source label as the renderer draws it, or nothing when it is empty or outside its time. */
export function StageSourceLabel({
  text,
  style,
  outTime,
  durationS,
  reducedMotion,
  interactive,
}: StageSourceLabelProps) {
  const canvas = useOutputCanvas();
  const prefersReduced = useReducedMotion();
  const isReduced = reducedMotion ?? prefersReduced;
  const shown = sourceLabelDisplayText(text);
  usePreviewFonts([shown ? style.fontFamily : null]);
  const layout = useMemo(() => sourceLabelLayout(shown, style, canvas), [shown, style, canvas]);
  const boxRects = useMemo(() => [{ ...layout.rect, x: 0, y: 0 }], [layout]);
  const { start, end } = sourceLabelWindow(style, durationS);
  if (!shown || isSourceLabelWindowHidden(style, durationS) || outTime < start || outTime > end + END_TOLERANCE_S) {
    return null;
  }

  const { rect, size, padH } = layout;
  const cqh = (px: number) => `${(px / canvas.height) * 100}cqh`;
  const fontSize = `${assSizeToCqh(size, fontMetrics(style.fontFamily).ass_em_scale, canvas)}cqh`;
  const isAnimated = style.animation.in !== "none" || style.animation.out !== "none";
  const boxLayer = style.box.enabled ? (
    <TextBoxLayer rects={boxRects} box={style.box} local />
  ) : undefined;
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
      {isAnimated ? (
        <div
          className="stage-source-label-anim"
          style={{ fontFamily: style.fontFamily, fontSize, color: style.color }}
        >
          <AnimatedTextOverlay
            text={shown}
            marks={null}
            charCount={typedCharCount(shown)}
            inType={style.animation.in}
            outType={style.animation.out}
            elapsed={outTime - start}
            total={end - start}
            reducedMotion={isReduced}
            innerBoxStyle={{
              paddingInline: cqh(padH),
              lineHeight: cqh(rect.h),
              whiteSpace: "pre",
            }}
            boxLayer={boxLayer}
            textOpacity={style.opacity}
            effects={style.shadow ? { glow: null, shadow: style.shadow, assOutlinePx: 0 } : null}
          />
        </div>
      ) : (
        <>
          <TextBoxLayer rects={boxRects} box={style.box} local />
          <span
            className="stage-source-label-text"
            style={{
              left: cqh(padH),
              fontFamily: style.fontFamily,
              fontSize,
              lineHeight: cqh(rect.h),
              color: style.color,
              opacity: style.opacity,
              filter: shadowFilter(style.shadow, canvas),
            }}
          >
            {shown}
          </span>
        </>
      )}
      {interactive?.selected ? interactive.handles : null}
    </div>
  );
}
