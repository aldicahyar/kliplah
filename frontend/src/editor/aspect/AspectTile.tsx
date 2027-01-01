import { useEffect, useMemo, useRef, type CSSProperties } from "react";
import type { FontOption } from "../../api/system";
import {
  activeLayoutAt,
  previewStyleFromEffective,
  subtitleMarginPct,
} from "../../lib/clipPreview";
import { areaCropCut, isCropLayout, sourceBox, type SourceSize } from "../../lib/framing";
import { readNameLabel } from "../../lib/nameLabel";
import { shownPeople, type SplitPerson } from "../../lib/peopleSplit";
import { readTitlePanel } from "../../lib/titlePanel";
import { hookMaxWidth, wrapText } from "../../lib/wrapText";
import { CanvasProvider } from "../CanvasContext";
import type { OutputCanvas } from "../canvas";
import { lineCaptionLanguage, readLanguageMode } from "../captionLanguage";
import type { DocContext, EditDoc } from "../doc";
import { titleLanguage } from "../keyword/keywordDoc";
import { titleMarks } from "../keyword/titleMarks";
import { MarkedText } from "../stage/MarkedText";
import { NameLabelLayer } from "../stage/NameLabelLayer";
import { drawPeopleSplit } from "../stage/peopleSplitDraw";
import { PictureArea } from "../stage/PictureArea";
import { TitlePanelLayer } from "../stage/TitlePanelLayer";
import { usePanelScene } from "../stage/usePanelScene";
import { keywordsBefore, resolveCaptionLook } from "../keyword/captionLook";
import { StageCaption } from "../stage/StageCaption";
import { TextBoxLayer, resolveStageSubtitleBox } from "../stage/TextBoxLayer";
import { toTextEffectStyle } from "../stage/TextEffects";
import {
  anchorPositionStyle,
  hookTextStyle,
  subtitleTextStyle,
} from "../stage/textOverlayStyle";
import { centeredBoxRects } from "../textBox";

export interface AspectTileProps {
  outputCanvas: OutputCanvas;
  doc: EditDoc;
  ctx?: DocContext;
  playerTime: number;
  effectiveStyle: Record<string, unknown>;
  fonts?: ReadonlyArray<FontOption>;
  frameVideo: HTMLVideoElement | null;
  sourceSize: SourceSize | null;
  frameTick: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const TILE_CANVAS_MAX_SIDE = 240;
const EMPTY_PARAMS: Record<string, unknown> = {};

function tileCanvasSize(outputCanvas: OutputCanvas): { width: number; height: number } {
  const longest = Math.max(outputCanvas.width, outputCanvas.height);
  const scale = TILE_CANVAS_MAX_SIDE / longest;
  return {
    width: Math.max(2, Math.round((outputCanvas.width * scale) / 2) * 2),
    height: Math.max(2, Math.round((outputCanvas.height * scale) / 2) * 2),
  };
}

function drawTileSplit(
  ctx: CanvasRenderingContext2D,
  video: HTMLVideoElement,
  people: SplitPerson[],
  srcSize: SourceSize,
  outputCanvas: OutputCanvas,
): void {
  const picture = { source: video, width: video.videoWidth, height: video.videoHeight };
  try {
    drawPeopleSplit(ctx, picture, people, srcSize, outputCanvas, tileCanvasSize(outputCanvas));
  } catch (err) {
    console.warn("Gagal menggambar pratinjau rasio %s.", outputCanvas.id, err);
  }
}

function drawTileFrame(
  canvasEl: HTMLCanvasElement,
  video: HTMLVideoElement | null,
  sourceSize: SourceSize | null,
  layoutName: string,
  params: Record<string, unknown>,
  solidColor: string | undefined,
  outputCanvas: OutputCanvas,
): void {
  const ctx = canvasEl.getContext("2d");
  if (!ctx) return;

  ctx.fillStyle = layoutName === "fit_solid" && solidColor ? solidColor : "#0f100a";
  ctx.fillRect(0, 0, canvasEl.width, canvasEl.height);

  if (!video || video.readyState < 2 || video.videoWidth <= 0 || video.videoHeight <= 0) {
    return;
  }

  const srcSize = sourceSize ?? { width: video.videoWidth, height: video.videoHeight };
  const people = shownPeople(layoutName, params);
  if (people.length > 0) {
    drawTileSplit(ctx, video, people, srcSize, outputCanvas);
    return;
  }
  const cut = isCropLayout(layoutName) && outputCanvas.full ? areaCropCut(layoutName, params, srcSize, outputCanvas) : null;
  if (layoutName === "fit_blur" || (cut && cut.box.width < outputCanvas.width)) {
    const coverScale = Math.max(canvasEl.width / srcSize.width, canvasEl.height / srcSize.height);
    const bgW = srcSize.width * coverScale;
    const bgH = srcSize.height * coverScale;
    ctx.save();
    try {
      ctx.filter = "blur(8px) brightness(0.65)";
      ctx.drawImage(video, (canvasEl.width - bgW) / 2, (canvasEl.height - bgH) / 2, bgW, bgH);
    } catch (err) {
      console.warn("Gagal menggambar latar blur rasio %s.", outputCanvas.id, err);
    } finally {
      ctx.restore();
    }
  }
  try {
    const box = sourceBox(layoutName, params, srcSize, outputCanvas);
    const scaleX = canvasEl.width / outputCanvas.width;
    const scaleY = canvasEl.height / outputCanvas.height;
    ctx.drawImage(
      video,
      box.x * scaleX,
      box.y * scaleY,
      box.width * scaleX,
      box.height * scaleY,
    );
  } catch (err) {
    console.warn("Gagal menggambar pratinjau rasio %s.", outputCanvas.id, err);
  }
}

/** Miniature static preview of a clip in a target `OutputCanvas` with hook and subtitle text. */
export function AspectTile({
  outputCanvas,
  doc,
  ctx,
  playerTime,
  effectiveStyle,
  fonts,
  frameVideo,
  sourceSize,
  frameTick,
}: AspectTileProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const panelStyle = useMemo(() => readTitlePanel(effectiveStyle), [effectiveStyle]);
  const nameLabelStyle = useMemo(() => readNameLabel(effectiveStyle), [effectiveStyle]);
  const hookLanguage = ctx ? titleLanguage(doc, ctx) : null;
  const panelScene = usePanelScene({
    title: doc.hook_text,
    marks: doc.hook_marks,
    language: hookLanguage,
    style: effectiveStyle,
    segments: doc.layout_segments,
    canvas: outputCanvas,
    sourceLabel: "",
    logo: null,
  });
  const size = useMemo(() => tileCanvasSize(panelScene.area), [panelScene.area]);
  const activeLayout = activeLayoutAt(doc.layout_segments, playerTime);
  const layoutName = activeLayout?.layout ?? "fit_blur";
  const activeParams = activeLayout?.params ?? EMPTY_PARAMS;
  const bgRecord = isRecord(effectiveStyle.background) ? effectiveStyle.background : undefined;
  const solidColor =
    layoutName === "fit_solid"
      ? typeof activeParams.color === "string"
        ? activeParams.color
        : typeof bgRecord?.color === "string"
          ? bgRecord.color
          : undefined
      : undefined;

  useEffect(() => {
    const el = canvasRef.current;
    if (!el) return;
    drawTileFrame(el, frameVideo, sourceSize, layoutName, activeParams, solidColor, panelScene.area);
  }, [frameVideo, sourceSize, frameTick, layoutName, activeParams, solidColor, panelScene.area, size]);

  const effPreview = useMemo(
    () => previewStyleFromEffective(effectiveStyle, fonts, outputCanvas),
    [effectiveStyle, fonts, outputCanvas],
  );
  const hookText = !panelScene.panel && effPreview.hook.enabled ? doc.hook_text.trim() : "";
  const wrappedHook = hookText
    ? wrapText(hookText, hookMaxWidth(effPreview.hook.assSize, outputCanvas))
    : "";
  const hookMarks = titleMarks(doc.hook_text, doc.hook_marks, effPreview.hook.markColor, hookLanguage);
  const hookRects =
    wrappedHook && effPreview.hook.box.enabled
      ? centeredBoxRects(
          wrappedHook.split("\n"),
          effPreview.hook.fontFamily,
          effPreview.hook.assSize,
          outputCanvas.width / 2,
          outputCanvas.height / 2,
          effPreview.hook.box,
          effPreview.hook.box.width,
          outputCanvas,
        )
      : [];

  const subLine = effPreview.subtitle.enabled
    ? (doc.subtitles.find((l) => playerTime >= l.start && playerTime <= l.end) ??
      doc.subtitles[0] ??
      null)
    : null;
  const subLangMode = readLanguageMode(effectiveStyle);
  const hasVisibleSub = Boolean(
    subLine &&
      (subLangMode === "original"
        ? (subLine.text_original ?? subLine.text).trim()
        : subLine.text.trim() || (subLangMode === "bilingual" && subLine.text_original?.trim())),
  );
  const subLang = subLine && ctx ? lineCaptionLanguage(subLine, effectiveStyle, ctx) : null;
  const look = subLine
    ? resolveCaptionLook(effPreview, subLine, keywordsBefore(doc.subtitles, subLine.id, subLangMode), subLangMode)
    : null;
  const subBoxInfo =
    subLine && look && hasVisibleSub
      ? resolveStageSubtitleBox(subLine, look, subLangMode, subLang, outputCanvas)
      : null;
  const hasSubBoxRects = Boolean(subBoxInfo && subBoxInfo.rects.length > 0);
  const subMargin = subtitleMarginPct(outputCanvas);

  const boxStyle: CSSProperties & { "--canvas-ratio": string } = {
    aspectRatio: `${outputCanvas.width} / ${outputCanvas.height}`,
    "--canvas-ratio": String(outputCanvas.width / outputCanvas.height),
  };

  return (
    <div className="aspect-tile-frame" aria-hidden="true" inert>
      <div className="aspect-tile-box" style={boxStyle}>
        <PictureArea top={panelScene.top} canvas={outputCanvas}>
          <canvas
            ref={canvasRef}
            className="aspect-tile-canvas"
            width={size.width}
            height={size.height}
          />
        </PictureArea>
        {panelScene.panel ? (
          <TitlePanelLayer layout={panelScene.panel} panel={panelStyle} markRanges={panelScene.markRanges} canvas={outputCanvas} />
        ) : null}
        <NameLabelLayer spans={panelScene.spans} time={playerTime} style={nameLabelStyle} minY={panelScene.corners.firstNameMinY} canvas={outputCanvas} />
        <CanvasProvider value={outputCanvas}>
          {wrappedHook ? (
            <div
              className="clip-hook-overlay"
              style={{
                ...anchorPositionStyle(effPreview.hook.anchor, effPreview.hook.offsetPct),
                ...hookTextStyle(effPreview.hook, effPreview.hook.fontFamily, outputCanvas),
              }}
            >
              {hookRects.length > 0 ? (
                <TextBoxLayer rects={hookRects} box={effPreview.hook.box} local />
              ) : null}
              <span style={{ position: "relative", zIndex: 1 }}>
                <MarkedText text={wrappedHook} marks={hookMarks} />
              </span>
            </div>
          ) : null}

          {subLine && look && hasVisibleSub ? (
            <>
              {subBoxInfo && hasSubBoxRects ? (
                <TextBoxLayer
                  rects={subBoxInfo.rects}
                  box={effPreview.subtitle.box}
                  className="editor-box-layer-sub"
                />
              ) : null}
              <div
                className="clip-subtitle-overlay"
                style={{
                  ...(subBoxInfo
                    ? {
                        top: `${subBoxInfo.topPct}%`,
                        bottom: "auto",
                        left: hasSubBoxRects ? "0%" : `${subMargin}%`,
                        right: hasSubBoxRects ? "0%" : `${subMargin}%`,
                      }
                    : {
                        ...anchorPositionStyle(
                          effPreview.subtitle.anchor,
                          effPreview.subtitle.offsetPct,
                        ),
                        left: `${subMargin}%`,
                        right: `${subMargin}%`,
                      }),
                  ...subtitleTextStyle(look.preview, outputCanvas),
                }}
              >
                <StageCaption
                  line={subLine}
                  clipAnimation={effPreview.subtitle.animation}
                  outTime={playerTime}
                  style={{
                    fontFamily: effPreview.fontFamily,
                    size: effPreview.subtitle.assSize,
                    color: look.preview.subtitle.color,
                    highlightColor: effPreview.subtitle.highlightColor,
                    mode: effPreview.subtitle.mode,
                    uppercase: effPreview.subtitle.uppercase,
                    languageMode: subLangMode,
                  }}
                  language={subLang}
                  reducedMotion={true}
                  boxed={hasSubBoxRects}
                  emphasis={look.emphasis}
                  keyword={look.keyword}
                  effects={toTextEffectStyle(effPreview.subtitle)}
                />
              </div>
            </>
          ) : null}
        </CanvasProvider>
      </div>
    </div>
  );
}
