import type { CSSProperties } from "react";
import { assSizeToCqh, type PreviewBoxStyle } from "../../lib/clipPreview";
import type { Overlay } from "../../lib/overlayEdit";
import { hookMaxWidth, wrapText } from "../../lib/wrapText";
import { textWidth } from "../captionLayout";
import { AnimatedTextOverlay } from "../stage/AnimatedTextOverlay";
import {
  boxOverlayStyle,
  boxPaddingXPx,
  boxPlacement,
  hookTextStyle,
  labelBox,
  labelSize,
  labelTextStyle,
} from "../stage/textOverlayStyle";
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
}: TextOverlaySampleProps) {
  const charCount = text.replace(/\n/g, "").length;
  const boxStyle = box && boxOverlayStyle(box);
  const paddingPx = box ? boxPaddingXPx(box) : 0;
  const placement = boxPlacement(box !== null, type !== "none", false);
  const widest = Math.max(...text.split("\n").map((row) => textWidth(row, fontFamily, size)));
  return (
    <SampleStage heightPx={sampleStageHeightPx(fontPct, widest, paddingPx)}>
      <div className="anim-sample-text" style={{ ...textStyle, ...(placement.outer ? boxStyle : {}) }}>
        <AnimatedTextOverlay
          text={text}
          charCount={charCount}
          inType={direction === "in" ? type : "none"}
          outType={direction === "out" ? type : "none"}
          elapsed={timeS ?? stillInOutElapsed(direction, type, charCount)}
          total={SAMPLE_LINE_END_S}
          reducedMotion={false}
          innerBoxStyle={placement.inner ? boxStyle : null}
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
