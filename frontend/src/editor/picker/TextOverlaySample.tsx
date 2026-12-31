import type { CSSProperties } from "react";
import { assSizeToCqh, type PreviewBoxStyle, type TextEffectStyle } from "../../lib/clipPreview";
import type { Overlay } from "../../lib/overlayEdit";
import { hookMaxWidth, wrapText } from "../../lib/wrapText";
import { CanvasProvider } from "../CanvasContext";
import { DEFAULT_CANVAS } from "../canvas";
import { fontMetrics, textWidth } from "../captionLayout";
import type { MarkedRanges } from "../keyword/titleMarks";
import {
  sourceLabelDisplayText,
  sourceLabelLayout,
  type SourceLabelStyle,
} from "../sourceLabel";
import { AnimatedTextOverlay } from "../stage/AnimatedTextOverlay";
import { TextBoxLayer } from "../stage/TextBoxLayer";
import { toTextEffectStyle } from "../stage/TextEffects";
import {
  hookTextStyle,
  labelBox,
  labelSize,
  labelTextStyle,
} from "../stage/textOverlayStyle";
import { typedCharCount } from "../textAnimation";
import { CANVAS_HEIGHT_PX, CANVAS_WIDTH_PX, centeredBoxRects } from "../textBox";
import { SampleStage, useSamplePreview } from "./SampleStage";
import {
  SAMPLE_LINE_END_S,
  sampleStageHeightPx,
  stillInOutElapsed,
  type SampleDirection,
} from "./animationSample";

interface SampleMotion {
  text: string;
  direction: SampleDirection;
  type: string;
  timeS: number | null;
}

interface TextOverlaySampleProps extends SampleMotion {
  textStyle: CSSProperties;
  fontPct: number;
  fontFamily: string;
  size: number;
  box: PreviewBoxStyle | null;
  marks?: MarkedRanges | null;
  effects?: TextEffectStyle | null;
}

function TextOverlaySample({
  text,
  direction,
  type,
  timeS,
  textStyle,
  fontPct,
  fontFamily,
  size,
  box,
  marks = null,
  effects = null,
}: TextOverlaySampleProps) {
  const charCount = typedCharCount(text);
  const paddingPx = box ? Math.max(4, Math.round(box.padding * 0.6)) : 0;
  const rows = text.split("\n");
  const widest = Math.max(...rows.map((row) => textWidth(row, fontFamily, size)));
  const boxRects = box
    ? centeredBoxRects(rows, fontFamily, size, CANVAS_WIDTH_PX / 2, CANVAS_HEIGHT_PX / 2, box, box.width)
    : [];
  const boxLayer =
    box && boxRects.length > 0 ? <TextBoxLayer rects={boxRects} box={box} local /> : undefined;
  return (
    <SampleStage heightPx={sampleStageHeightPx(fontPct, widest, paddingPx)}>
      <div className="anim-sample-text" style={textStyle}>
        <AnimatedTextOverlay
          text={text}
          marks={marks}
          charCount={charCount}
          inType={direction === "in" ? type : "none"}
          outType={direction === "out" ? type : "none"}
          elapsed={timeS ?? stillInOutElapsed(direction, type, charCount)}
          total={SAMPLE_LINE_END_S}
          reducedMotion={false}
          innerBoxStyle={null}
          boxLayer={boxLayer}
          effects={effects}
        />
      </div>
    </SampleStage>
  );
}

export function HookSample({
  docStyle,
  text,
  marks,
  ...motion
}: SampleMotion & { docStyle: Record<string, unknown>; marks: MarkedRanges | null }) {
  const { hook, fontFamily } = useSamplePreview(docStyle);
  return (
    <TextOverlaySample
      {...motion}
      text={wrapText(text, hookMaxWidth(hook.assSize))}
      marks={marks}
      textStyle={hookTextStyle(hook, fontFamily)}
      fontPct={hook.fontPct}
      fontFamily={fontFamily}
      size={hook.assSize}
      box={hook.box.enabled ? hook.box : null}
      effects={toTextEffectStyle(hook)}
    />
  );
}

export function LabelSample({
  docStyle,
  overlay,
  ...motion
}: SampleMotion & { docStyle: Record<string, unknown>; overlay: Overlay }) {
  const { fontFamily, emScale } = useSamplePreview(docStyle);
  const size = labelSize(overlay);
  return (
    <TextOverlaySample
      {...motion}
      textStyle={labelTextStyle(overlay, fontFamily, emScale)}
      fontPct={assSizeToCqh(size, emScale)}
      fontFamily={fontFamily}
      size={size}
      box={labelBox(overlay)}
    />
  );
}

export function SourceLabelSample({
  style,
  text,
  direction,
  type,
  timeS,
}: SampleMotion & { style: SourceLabelStyle }) {
  const shown = sourceLabelDisplayText(text) || "Nama sumber";
  const layout = sourceLabelLayout(shown, style, DEFAULT_CANVAS);
  const cqh = (px: number) => `${(px / DEFAULT_CANVAS.height) * 100}cqh`;
  const fontPct = assSizeToCqh(layout.size, fontMetrics(style.fontFamily).ass_em_scale, DEFAULT_CANVAS);
  const paddingPx = style.box.enabled ? Math.max(4, Math.round(style.box.padding * 0.6)) : 0;
  const widest = textWidth(shown, style.fontFamily, layout.size);
  const charCount = typedCharCount(shown);
  const boxLayer = style.box.enabled ? (
    <TextBoxLayer rects={[{ ...layout.rect, x: 0, y: 0 }]} box={style.box} local />
  ) : undefined;
  const textStyle: CSSProperties = {
    fontFamily: style.fontFamily,
    fontSize: `${fontPct}cqh`,
    color: style.color,
  };
  return (
    <CanvasProvider value={DEFAULT_CANVAS}>
      <SampleStage heightPx={sampleStageHeightPx(fontPct, widest, paddingPx)}>
        <div className="anim-sample-text" style={textStyle}>
          <AnimatedTextOverlay
            text={shown}
            marks={null}
            charCount={charCount}
            inType={direction === "in" ? type : "none"}
            outType={direction === "out" ? type : "none"}
            elapsed={timeS ?? stillInOutElapsed(direction, type, charCount)}
            total={SAMPLE_LINE_END_S}
            reducedMotion={false}
            innerBoxStyle={{
              paddingInline: cqh(layout.padH),
              lineHeight: cqh(layout.rect.h),
              whiteSpace: "pre",
            }}
            boxLayer={boxLayer}
            textOpacity={style.opacity}
            effects={style.shadow ? { glow: null, shadow: style.shadow, assOutlinePx: 0 } : null}
          />
        </div>
      </SampleStage>
    </CanvasProvider>
  );
}
