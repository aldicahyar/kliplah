import type { CSSProperties } from "react";
import { assSizeToCqh, type PreviewBoxStyle, type TextEffectStyle } from "../../lib/clipPreview";
import type { Overlay } from "../../lib/overlayEdit";
import { hookMaxWidth, wrapText } from "../../lib/wrapText";
import { textWidth } from "../captionLayout";
import { AnimatedTextOverlay } from "../stage/AnimatedTextOverlay";
import { TextBoxLayer } from "../stage/TextBoxLayer";
import { toTextEffectStyle } from "../stage/TextEffects";
import {
  hookTextStyle,
  labelBox,
  labelSize,
  labelTextStyle,
} from "../stage/textOverlayStyle";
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
  effects = null,
}: TextOverlaySampleProps) {
  const charCount = text.replace(/\n/g, "").length;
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
  ...motion
}: SampleMotion & { docStyle: Record<string, unknown> }) {
  const { hook, fontFamily } = useSamplePreview(docStyle);
  return (
    <TextOverlaySample
      {...motion}
      text={wrapText(text, hookMaxWidth(hook.assSize))}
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
