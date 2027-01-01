import { useMemo } from "react";
import textBoxTable from "../../../../shared/text_box.json";
import { previewStyleFromEffective } from "../../lib/clipPreview";
import { cornerPlaces, type CornerPlaces } from "../../lib/cornerPlaces";
import { namedSpans, readNameLabel, type NameLabelStyle, type NameSpan } from "../../lib/nameLabel";
import { readTitlePanel, titlePanelLayout, type PanelLayout, type TitlePanelStyle } from "../../lib/titlePanel";
import { hookMaxWidth, wrapText } from "../../lib/wrapText";
import { pictureCanvas, type OutputCanvas } from "../canvas";
import { lineHeight } from "../captionLayout";
import { markCharRanges, type TextMark } from "../keyword/textMarks";
import { readSourceLabel, sourceLabelDisplayText, sourceLabelLayout } from "../sourceLabel";

export interface PanelSceneInput {
  title: string;
  marks: TextMark[];
  language: string | null;
  style: Record<string, unknown>;
  segments: ReadonlyArray<Record<string, unknown>>;
  canvas: OutputCanvas;
  sourceLabel: string;
  logo: { anchor: string; size: number; height?: number } | null;
  projectStyle?: Record<string, unknown>;
}

export interface PanelScene {
  panel: PanelLayout | null;
  panelStyle: TitlePanelStyle;
  nameLabelStyle: NameLabelStyle;
  area: OutputCanvas;
  top: number;
  spans: NameSpan[];
  corners: CornerPlaces;
  markRanges: Array<[number, number]>;
  fonts: Array<string | null>;
}

function titleBottom(
  hookText: string,
  style: Record<string, unknown>,
  canvas: OutputCanvas,
): number | null {
  const clean = sourceLabelDisplayText(hookText);
  const preview = previewStyleFromEffective(style, undefined, canvas);
  if (!clean || !preview.hook.enabled || preview.hook.anchor !== "top") return null;
  const maxWidth = hookMaxWidth(preview.hook.assSize, canvas);
  const wrapped = wrapText(clean, maxWidth);
  const lineCount = wrapped ? wrapped.split("\n").length : 0;
  const pad = preview.hook.box.enabled ? preview.hook.box.padding * textBoxTable.pad_v_ratio : 0;
  return preview.hook.offsetY + lineCount * lineHeight(preview.hook.fontFamily, preview.hook.assSize) + pad;
}

/** Single calculation of panel height, shorter picture area, active name spans, and corner offsets. */
export function usePanelScene({
  title,
  marks,
  language,
  style,
  segments,
  canvas,
  sourceLabel,
  logo,
  projectStyle,
}: PanelSceneInput): PanelScene {
  return useMemo(() => {
    const preview = previewStyleFromEffective(style, undefined, canvas);
    const panelStyle = readTitlePanel(style);
    const nameLabelStyle = readNameLabel(style);
    const hookText = preview.hook.enabled ? title : "";
    const markRanges = markCharRanges(
      title,
      marks.map((mark) => mark.i),
      language,
    );
    const panel = titlePanelLayout(hookText, panelStyle, canvas, language, markRanges.length > 0);
    const top = panel ? panel.height : 0;
    const area = pictureCanvas(canvas, top);
    const spans = namedSpans(segments, canvas, area);

    const srcStyle = readSourceLabel(style, projectStyle);
    const cleanSource = sourceLabelDisplayText(sourceLabel);
    const isAutoSource = srcStyle.x === null && srcStyle.y === null;
    const srcRect =
      cleanSource && isAutoSource ? sourceLabelLayout(cleanSource, srcStyle, canvas).rect : null;
    const corners = cornerPlaces({
      canvas,
      panelHeight: top,
      hasNames: spans.length > 0,
      titleBottom: top === 0 ? titleBottom(hookText, style, canvas) : null,
      sourceSize: srcRect ? [srcRect.w, srcRect.h] : null,
      logoAnchor: logo ? logo.anchor : null,
      logoHeight: logo ? (logo.height ?? logo.size) : 0,
    });
    return {
      panel,
      panelStyle,
      nameLabelStyle,
      area,
      top,
      spans,
      corners,
      markRanges,
      fonts: [panel ? panelStyle.fontFamily : null, spans.length > 0 ? nameLabelStyle.fontFamily : null],
    };
  }, [title, marks, language, style, segments, canvas, sourceLabel, logo, projectStyle]);
}
