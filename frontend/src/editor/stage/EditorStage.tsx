import { useEffect, useMemo } from "react";
import type { FontOption } from "../../api/system";
import {
  activeLayoutAt,
  activeSubtitleAt,
  activeSubtitleLineAt,
  assLineHeightCqh,
  assSizeToCqh,
  buildHookTextShadow,
  cropObjectPositionPct,
  hookVisibleAt,
  previewStyleFromEffective,
  SUBTITLE_MARGIN_PCT,
  type PreviewAnchor,
  type PreviewBoxStyle,
} from "../../lib/clipPreview";
import { ensureFontLoaded } from "../../lib/fontLoader";
import { activeLineId, formatClock } from "../../lib/subtitleEdit";
import type { UseClipPlaybackResult } from "../../lib/useClipPlayback";
import { hookMaxWidth, wrapText } from "../../lib/wrapText";
import type { DocContext, EditDoc } from "../doc";
import type { Selection } from "../selection";

export const SAFE_AREA = {
  topPct: 8,
  bottomPct: 20,
  rightPct: 12,
} as const;

export interface EditorStageProps {
  doc: EditDoc;
  ctx: DocContext;
  playback: UseClipPlaybackResult;
  fontUrl?: string;
  fonts?: ReadonlyArray<FontOption>;
  selection: Selection;
  onSelect: (sel: Selection) => void;
  safeArea: boolean;
  onToggleSafeArea: () => void;
}

const LABEL_DEFAULT_SIZE = 56;
const LABEL_DEFAULT_COLOR = "#FFFFFF";
const LABEL_DEFAULT_BOX_COLOR = "#000000";
const LABEL_DEFAULT_BOX_OPACITY = 0.6;
const LABEL_DEFAULT_BOX_PADDING = 16;
const LOGO_MARGIN_PX = 48;
const FACECAM_LAYOUT_SET = new Set(["facecam_gameplay", "gameplay_full", "facecam_full"]);

function logoAnchorStyle(anchor: string): Record<string, string> {
  const mx = `${((LOGO_MARGIN_PX / 1080) * 100).toFixed(3)}%`;
  const my = `${((LOGO_MARGIN_PX / 1920) * 100).toFixed(3)}%`;
  switch (anchor) {
    case "top-left":
      return { top: my, left: mx };
    case "top-center":
      return { top: my, left: "50%", transform: "translateX(-50%)" };
    case "bottom-left":
      return { bottom: my, left: mx };
    case "bottom-right":
      return { bottom: my, right: mx };
    case "top-right":
    default:
      return { top: my, right: mx };
  }
}

function anchorPositionStyle(anchor: PreviewAnchor, offsetPct: number): Record<string, string> {
  if (anchor === "top") return { top: `${offsetPct}%`, bottom: "auto" };
  if (anchor === "center") return { top: "50%", bottom: "auto", transform: "translateY(-50%)" };
  return { bottom: `${offsetPct}%`, top: "auto" };
}

function boxOverlayStyle(box: PreviewBoxStyle): Record<string, string> {
  const hex = box.color.replace("#", "");
  const r = Number.parseInt(hex.slice(0, 2), 16) || 0;
  const g = Number.parseInt(hex.slice(2, 4), 16) || 0;
  const b = Number.parseInt(hex.slice(4, 6), 16) || 0;
  return {
    backgroundColor: `rgba(${r}, ${g}, ${b}, ${box.opacity})`,
    padding: `${Math.max(2, Math.round(box.padding * 0.35))}px ${Math.max(4, Math.round(box.padding * 0.6))}px`,
  };
}

export function EditorStage({
  doc,
  playback,
  fontUrl,
  fonts,
  selection,
  onSelect,
  safeArea,
  onToggleSafeArea,
}: EditorStageProps) {
  const {
    videoRef,
    blurCanvasRef,
    activeSegment,
    outTime,
    duration,
    playing,
    videoAspect,
    mediaError,
    play: _play,
    videoProps,
  } = playback;
  void _play;

  const effPreview = useMemo(() => previewStyleFromEffective(doc.style, fonts), [doc.style, fonts]);

  useEffect(() => {
    if (effPreview.fontFamily && fontUrl) {
      void ensureFontLoaded(effPreview.fontFamily, fontUrl);
    }
  }, [effPreview.fontFamily, fontUrl]);

  const activeLayout = activeLayoutAt(doc.layout_segments, outTime);
  const layoutName = activeLayout?.layout ?? "fit_blur";
  const isCrop = layoutName === "face_crop";
  const isFitLayout = layoutName === "fit_blur" || layoutName === "fit_solid";
  const isFacecamLayout = FACECAM_LAYOUT_SET.has(layoutName);

  const fitY =
    isFitLayout && typeof activeLayout?.params?.y === "number"
      ? (activeLayout.params.y as number)
      : layoutName === "fit_solid"
        ? -0.15
        : 0;
  const fitScale =
    isFitLayout && typeof activeLayout?.params?.scale === "number"
      ? (activeLayout.params.scale as number)
      : 1;
  const fitTransform =
    isFitLayout && (fitY !== 0 || fitScale !== 1)
      ? `translateY(${Math.round(fitY * 1000) / 10}%) scale(${fitScale})`
      : undefined;

  const bgRecord = doc.style.background as Record<string, unknown> | undefined;
  const solidColor =
    layoutName === "fit_solid"
      ? typeof activeLayout?.params?.color === "string"
        ? (activeLayout.params.color as string)
        : typeof bgRecord?.color === "string"
          ? bgRecord.color
          : undefined
      : undefined;

  const cropX = typeof activeLayout?.params?.x === "number" ? (activeLayout.params.x as number) : 0.5;
  const cropZoom =
    typeof activeLayout?.params?.zoom === "number" && (activeLayout.params.zoom as number) > 1
      ? (activeLayout.params.zoom as number)
      : 1;

  const activeSubLine = useMemo(
    () => (effPreview.subtitle.enabled ? activeSubtitleLineAt(doc.subtitles, outTime) : null),
    [effPreview.subtitle.enabled, doc.subtitles, outTime],
  );
  const currentLineId = useMemo(
    () => (effPreview.subtitle.enabled ? activeLineId(doc.subtitles, outTime) : null),
    [effPreview.subtitle.enabled, doc.subtitles, outTime],
  );
  const subtitleText = effPreview.subtitle.enabled
    ? (activeSubLine?.text ?? activeSubtitleAt(doc.subtitles, outTime))
    : null;

  const hasNonLabelOverlay = doc.overlays.some(
    (o) => o.type === "arrow" || o.type === "emoji",
  );
  const speakerEmojiEnabled =
    (doc.style.subtitle as Record<string, unknown> | undefined)?.speaker_emoji === true;

  const rawLogo = doc.style.logo as Record<string, unknown> | null | undefined;
  const logoObj =
    rawLogo &&
    typeof rawLogo === "object" &&
    rawLogo.enabled !== false &&
    (typeof rawLogo.url === "string" || typeof rawLogo.asset_id === "string")
      ? {
          url:
            typeof rawLogo.url === "string"
              ? rawLogo.url
              : `/api/assets/${String(rawLogo.asset_id)}`,
          anchor: typeof rawLogo.anchor === "string" ? rawLogo.anchor : "top-right",
          size: typeof rawLogo.size === "number" ? rawLogo.size : 160,
          opacity: typeof rawLogo.opacity === "number" ? rawLogo.opacity : 0.9,
        }
      : null;

  return (
    <div className="editor-stage-inner">
      <div
        className="editor-stage-viewport"
        onClick={(e) => {
          if (e.target === e.currentTarget) onSelect(null);
        }}
      >
        <div
          className={`clip-source-video-wrap editor-stage-canvas${isCrop ? " is-crop" : " is-fit"}`}
          data-layout={layoutName}
          onClick={(e) => {
            if (e.target === e.currentTarget) onSelect(null);
          }}
        >
          {!isCrop ? (
            <canvas
              ref={blurCanvasRef}
              className={`clip-source-backdrop${layoutName === "fit_solid" ? " is-solid" : ""}`}
              style={solidColor ? { backgroundColor: solidColor } : undefined}
              width={48}
              height={85}
              aria-hidden="true"
            />
          ) : null}

          {activeSegment ? (
            <video
              ref={videoRef}
              className="clip-source-video"
              style={
                isCrop
                  ? {
                      objectFit: "cover",
                      objectPosition: `${cropObjectPositionPct(cropX, videoAspect)}% 50%`,
                      transform: cropZoom > 1 ? `scale(${cropZoom})` : undefined,
                    }
                  : {
                      objectFit: "contain",
                      transform: fitTransform,
                    }
              }
              preload="metadata"
              playsInline
              {...videoProps}
            />
          ) : null}

          {mediaError ? (
            <div className="editor-stage-media-error" role="status">
              {mediaError}
            </div>
          ) : null}

          {hookVisibleAt(effPreview.hook, outTime) && doc.hook_text.trim() ? (
            <div
              className={`clip-hook-overlay editor-stage-el${
                selection?.kind === "hook" ? " is-selected" : ""
              }`}
              style={{
                ...anchorPositionStyle(effPreview.hook.anchor, effPreview.hook.offsetPct),
                fontSize: `${effPreview.hook.fontPct}cqh`,
                lineHeight: `${effPreview.hook.lineHeightPct}cqh`,
                fontFamily: effPreview.fontFamily,
                whiteSpace: "pre-line",
                maxWidth: "none",
                ...(effPreview.hook.box.enabled ? boxOverlayStyle(effPreview.hook.box) : {}),
                color: effPreview.hook.color,
                textShadow: buildHookTextShadow(
                  effPreview.hook.outlineColor,
                  effPreview.hook.outlineWidthPx,
                ),
              }}
              onClick={(e) => {
                e.stopPropagation();
                onSelect({ kind: "hook" });
              }}
            >
              {wrapText(doc.hook_text, hookMaxWidth(effPreview.hook.assSize))}
            </div>
          ) : null}

          {subtitleText ? (
            <div
              className={`clip-subtitle-overlay editor-stage-el${
                selection?.kind === "line" && currentLineId !== null && selection.id === currentLineId
                  ? " is-selected"
                  : ""
              }`}
              style={{
                ...anchorPositionStyle(effPreview.subtitle.anchor, effPreview.subtitle.offsetPct),
                left: `${SUBTITLE_MARGIN_PCT}%`,
                right: `${SUBTITLE_MARGIN_PCT}%`,
                textWrap: "balance",
                fontFamily: effPreview.fontFamily,
                ...(effPreview.subtitle.box.enabled
                  ? boxOverlayStyle(effPreview.subtitle.box)
                  : {}),
                color: effPreview.subtitle.color,
                fontSize: `${effPreview.subtitle.fontPct}cqh`,
                lineHeight: `${effPreview.subtitle.lineHeightPct}cqh`,
                textTransform: effPreview.subtitle.uppercase ? "uppercase" : undefined,
                textShadow: buildHookTextShadow(
                  effPreview.subtitle.outlineColor,
                  effPreview.subtitle.outlineWidthPx,
                ),
              }}
              onClick={(e) => {
                e.stopPropagation();
                if (currentLineId !== null) {
                  onSelect({ kind: "line", id: currentLineId });
                }
              }}
            >
              {subtitleText}
            </div>
          ) : null}

          {doc.overlays
            .filter((o) => outTime >= o.start && outTime <= o.end)
            .map((o) => {
              const isSelected = selection?.kind === "overlay" && selection.id === o.id;
              if (o.type === "label") {
                if (!(o.text ?? "").trim()) return null;
                const lblSize =
                  typeof o.style?.size === "number" ? o.style.size : LABEL_DEFAULT_SIZE;
                const lblColor =
                  typeof o.style?.color === "string" ? o.style.color : LABEL_DEFAULT_COLOR;
                const box = o.style?.box;
                const boxStyle = box?.enabled
                  ? boxOverlayStyle({
                      enabled: true,
                      color:
                        typeof box.color === "string" ? box.color : LABEL_DEFAULT_BOX_COLOR,
                      opacity:
                        typeof box.opacity === "number"
                          ? box.opacity
                          : LABEL_DEFAULT_BOX_OPACITY,
                      padding:
                        typeof box.padding === "number"
                          ? box.padding
                          : LABEL_DEFAULT_BOX_PADDING,
                    })
                  : {};
                return (
                  <div
                    key={o.id}
                    className={`clip-label-overlay editor-stage-el${
                      isSelected ? " is-selected" : ""
                    }`}
                    style={{
                      left: `${o.x * 100}%`,
                      top: `${o.y * 100}%`,
                      transform: `translate(-50%, -50%) rotate(${o.rotation}deg)`,
                      fontSize: `${assSizeToCqh(lblSize, effPreview.emScale)}cqh`,
                      lineHeight: `${assLineHeightCqh(lblSize)}cqh`,
                      color: lblColor,
                      fontFamily: effPreview.fontFamily,
                      ...boxStyle,
                    }}
                    onClick={(e) => {
                      e.stopPropagation();
                      onSelect({ kind: "overlay", id: o.id });
                    }}
                  >
                    {o.text}
                  </div>
                );
              }

              const placeholderSize =
                typeof o.style?.size === "number" ? o.style.size : LABEL_DEFAULT_SIZE;
              const sizePct = Math.max(4, (placeholderSize / 1080) * 100);
              return (
                <div
                  key={o.id}
                  className={`editor-stage-placeholder-overlay editor-stage-el${
                    isSelected ? " is-selected" : ""
                  }`}
                  style={{
                    left: `${o.x * 100}%`,
                    top: `${o.y * 100}%`,
                    width: `${sizePct}%`,
                    height: `${sizePct * (9 / 16)}%`,
                    transform: "translate(-50%, -50%)",
                  }}
                  onClick={(e) => {
                    e.stopPropagation();
                    onSelect({ kind: "overlay", id: o.id });
                  }}
                >
                  {o.type === "arrow" ? "Panah" : "Emoji"}
                </div>
              );
            })}

          {logoObj ? (
            <img
              src={logoObj.url}
              alt="Logo klip"
              className={`editor-stage-logo editor-stage-el${
                selection?.kind === "logo" ? " is-selected" : ""
              }`}
              style={{
                ...logoAnchorStyle(logoObj.anchor),
                width: `${(logoObj.size / 1080) * 100}%`,
                opacity: logoObj.opacity,
              }}
              onClick={(e) => {
                e.stopPropagation();
                onSelect({ kind: "logo" });
              }}
            />
          ) : null}

          {safeArea ? (
            <div
              className="editor-safe-area"
              aria-hidden="true"
              style={{
                top: `${SAFE_AREA.topPct}%`,
                bottom: `${SAFE_AREA.bottomPct}%`,
                right: `${SAFE_AREA.rightPct}%`,
                left: "0%",
              }}
            />
          ) : null}
        </div>
      </div>

      <div className="editor-stage-controls">
        <div className="editor-stage-transport">
          <button
            type="button"
            className="editor-btn"
            onClick={() => playback.seek(0)}
          >
            Ke awal
          </button>
          <button
            type="button"
            className="editor-btn"
            onClick={() => playback.stepFrame(-1)}
          >
            Mundur 1 bingkai
          </button>
          <button
            type="button"
            className="editor-btn is-active"
            onClick={() => playback.toggle()}
          >
            {playing ? "Jeda" : "Putar"}
          </button>
          <button
            type="button"
            className="editor-btn"
            onClick={() => playback.stepFrame(1)}
          >
            Maju 1 bingkai
          </button>
          <span className="tabular editor-stage-clock">
            {`${formatClock(outTime)} / ${formatClock(duration)}`}
          </span>
        </div>

        <div className="editor-stage-toggles">
          <button
            type="button"
            className={`editor-btn${safeArea ? " is-active" : ""}`}
            aria-pressed={safeArea}
            onClick={onToggleSafeArea}
          >
            Area aman
          </button>
        </div>
      </div>

      {hasNonLabelOverlay || speakerEmojiEnabled || isFacecamLayout ? (
        <div className="editor-stage-notes">
          {hasNonLabelOverlay ? (
            <p className="key-footnote">Panah dan emoji terlihat setelah render</p>
          ) : null}
          {speakerEmojiEnabled ? (
            <p className="key-footnote">Emoji pembicara terlihat setelah render</p>
          ) : null}
          {isFacecamLayout ? (
            <p className="key-footnote">
              Pratinjau kira-kira; susunan facecam terlihat setelah render
            </p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
