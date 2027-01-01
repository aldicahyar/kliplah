import { useMemo } from "react";
import textBoxTable from "../../../../shared/text_box.json";
import { previewStyleFromEffective } from "../../lib/clipPreview";
import { cornerPlaces, nameFloor, type CornerPlaces } from "../../lib/cornerPlaces";
import { namedSpans, nameLabelLayout, readNameLabel, type NameLabelStyle, type NameSpan } from "../../lib/nameLabel";
import { readTitlePanel, titlePanelLayout, type PanelLayout, type TitlePanelStyle } from "../../lib/titlePanel";
import { useImageRatio } from "../../lib/useImageRatio";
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
  logo: { url: string; anchor: string; size: number } | null;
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
  // Callers build `logo` on every render, so the scene depends on its values and not on the object.
  const logoAnchor = logo ? logo.anchor : null;
  const logoRatio = useImageRatio(logo ? logo.url : null) ?? 1;
  const logoHeight = logo ? Math.round(logo.size * logoRatio) : 0;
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
    const sourceSize = srcRect ? ([srcRect.w, srcRect.h] as const) : null;
    const places = cornerPlaces({
      canvas,
      panelHeight: top,
      hasNames: spans.length > 0,
      titleBottom: top === 0 ? titleBottom(hookText, style, canvas) : null,
      sourceSize,
      logoAnchor,
      logoHeight,
    });
    const firstLabels = spans
      .filter((span) => span.isFirst)
      .map((span) => nameLabelLayout(span.person, nameLabelStyle, span.region, places.firstNameMinY).rect);
    const corners = { ...places, firstNameMinY: nameFloor(places, sourceSize, firstLabels) };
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
  }, [title, marks, language, style, segments, canvas, sourceLabel, logoAnchor, logoHeight, projectStyle]);
}
