import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { ApiError } from "../api/client";
import { LoadingRule } from "./LoadingRule";
import { useUpdateClipLayout, type ClipWithStyleOut } from "../api/clips";
import { useBurnedSubtitles, useProjectTranscript, useSetSubtitleOffset } from "../api/projects";
import { useFonts } from "../api/system";
import { shownPeople } from "../lib/peopleSplit";
import {
  activeLayoutAt,
  activeSubtitleAt,
  activeSubtitleLineAt,
  readSubtitleLines,
  buildHookTextShadow,
  DEFAULT_ASS_EM_SCALE,
  extractClipSentences,
  hookVisibleAt,
  layoutLabel,
  normalizeClipPieces,
  previewStyleFromEffective,
  subtitleMarginPct,
  wholeClipLayout,
  type HookOverlayStyle,
  type SubtitleOverlayStyle,
} from "../lib/clipPreview";
import { canvasFor } from "../editor/canvas";
import { CanvasProvider } from "../editor/CanvasContext";
import { keepSavedNames } from "../lib/nameApply";
import { logoAnchorStyle } from "../editor/stageGeometry";
import { useStageFraming } from "../editor/stage/useStageFraming";
import { TextBoxLayer, resolveStageSubtitleBox } from "../editor/stage/TextBoxLayer";
import { StageCaption } from "../editor/stage/StageCaption";
import { TextEffects, toTextEffectStyle } from "../editor/stage/TextEffects";
import { titleLanguage } from "../editor/keyword/keywordDoc";
import type { TextMark } from "../editor/keyword/textMarks";
import { titleMarks } from "../editor/keyword/titleMarks";
import { MarkedText } from "../editor/stage/MarkedText";
import { keywordsBefore, resolveCaptionLook } from "../editor/keyword/captionLook";
import {
  anchorPositionStyle,
  hookTextStyle,
  labelBoxData,
  labelTextStyle,
} from "../editor/stage/textOverlayStyle";
import {
  clipCaptionLanguage,
  readLanguageMode,
  shownLanguage,
  type CaptionLanguages,
} from "../editor/captionLanguage";
import { centeredBoxRects } from "../editor/textBox";
import { usePreviewFonts } from "../lib/usePreviewFonts";
import type { Overlay } from "../lib/overlayEdit";
import { PLAYBACK_RATES } from "../lib/playerPrefs";
import { drawBlurBackdrop, useClipPlayback } from "../lib/useClipPlayback";
import { hookMaxWidth, wrapText } from "../lib/wrapText";
import { readSourceLabel } from "../editor/sourceLabel";
import { PeopleSplitLayer } from "../editor/stage/PeopleSplitLayer";
import { PictureArea } from "../editor/stage/PictureArea";
import { TitlePanelLayer } from "../editor/stage/TitlePanelLayer";
import { NameLabelLayer } from "../editor/stage/NameLabelLayer";
import { usePanelScene } from "../editor/stage/usePanelScene";
import { StageSourceLabel } from "../editor/stage/StageSourceLabel";

export interface PlayerCommand {
  seq: number;
  kind: "toggle" | "seekBy" | "toggleLoop" | "playFrom" | "seek";
  deltaSec?: number;
  atSec?: number;
}

export interface ClipSourcePlayerProps {
  clipId: string;
  projectId: string;
  aspect?: string | null;
  pieces: unknown;
  projectRanges: number[][] | null | undefined;
  hookText: string;
  hookMarks?: TextMark[];
  hookStyle: HookOverlayStyle;
  /** V2 P-16: per-time layout on the clip output timeline (fit_blur, face_crop, ...). */
  layoutSegments?: unknown;
  /** V3 1a: saved automatic reframe segments before user override. */
  autoLayoutSegments?: unknown;
  /** V2 P-17: subtitle lines on the clip output timeline. */
  subtitles?: unknown;
  subtitleStyle?: SubtitleOverlayStyle;
  effectiveStyle?: Record<string, unknown>;
  /** Project languages; boxed Japanese/Chinese text needs them to wrap like the render. */
  captionLanguages?: CaptionLanguages | null;
  durationSec?: number;
  playerCommand?: PlayerCommand | null;
  trimSlot?: ReactNode;
  autoPlay?: boolean;
  onTimeChange?: (outTime: number, isPlaying: boolean) => void;
  /**
   * Saves through the page's save queue. The builder runs against the latest server clip when the save is sent,
   * so a trim queued before the click is taken into account; return null to skip (V11a verification X, Penting 4).
   */
  saveLayoutVia?: (build: (latest: ClipWithStyleOut) => unknown[] | null) => Promise<unknown>;
  /** Disables the whole-clip layout buttons (render queued or running, trim being saved). */
  layoutDisabled?: boolean;
  overlays?: Overlay[];
  selectedOverlayId?: string | null;
  onOverlayMove?: (
    id: string,
    x: number,
    y: number,
    final: boolean,
    opts?: { debounce?: boolean; delta?: boolean },
  ) => void;
  logo?: { url: string; anchor: string; size: number; opacity: number } | null;
  /** Text of the source label; drawn only together with `effectiveStyle`, which says how it looks. */
  sourceLabelText?: string;
  onClose?: () => void;
}

const FACECAM_LAYOUT_SET = new Set(["facecam_gameplay", "gameplay_full", "facecam_full"]);
const EMPTY_PARAMS: Record<string, unknown> = {};
const NO_MARKS: TextMark[] = [];

function clamp01(n: number): number {
  return Math.round(Math.max(0, Math.min(1, n)) * 10000) / 10000;
}

function formatSecShort(sec: number): string {
  const total = Math.max(0, Math.floor(sec));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const mm = String(m).padStart(2, "0");
  const ss = String(s).padStart(2, "0");
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

/** Inline 480p source proxy preview player for `/tinjau` with multi-piece & transcript support. */
export function ClipSourcePlayer({
  clipId,
  projectId,
  aspect = null,
  pieces,
  projectRanges,
  hookText,
  hookMarks = NO_MARKS,
  hookStyle,
  layoutSegments,
  autoLayoutSegments,
  subtitles,
  subtitleStyle,
  effectiveStyle,
  captionLanguages = null,
  durationSec,
  playerCommand = null,
  trimSlot = null,
  autoPlay = true,
  onTimeChange,
  saveLayoutVia,
  layoutDisabled = false,
  overlays,
  selectedOverlayId = null,
  onOverlayMove,
  logo = null,
  sourceLabelText = "",
  onClose,
}: ClipSourcePlayerProps) {
  const normalizedPieces = useMemo(
    () => normalizeClipPieces(pieces, projectId),
    [pieces, projectId],
  );

  const playback = useClipPlayback({
    clipId,
    projectId,
    pieces,
    projectRanges,
    durationSec,
    autoPlay,
    onTimeChange,
  });

  const {
    videoRef,
    blurCanvasRef,
    segments,
    activeSegment,
    segmentIndex,
    outTime,
    duration: totalDuration,
    playing: isPlaying,
    isEnded,
    looping,
    setLooping,
    mediaError,
    prefs,
    updatePrefs,
    toggle: handleTogglePlayPause,
    seek: handleSeekTo,
    seekBy: handleSeekBy,
    replay: handleReplay,
    videoProps,
  } = playback;

  const [actionError, setActionError] = useState<string | null>(null);
  const [layoutSaving, setLayoutSaving] = useState(false);
  const layoutMutation = useUpdateClipLayout();
  const offsetMutation = useSetSubtitleOffset();
  const burnedQuery = useBurnedSubtitles(projectId, true);
  const playButtonRef = useRef<HTMLButtonElement | null>(null);
  const prevCommandSeqRef = useRef<number | null>(playerCommand?.seq ?? null);

  useEffect(() => {
    playButtonRef.current?.focus({ preventScroll: true });
  }, [clipId]);

  const outputCanvas = canvasFor(aspect);
  const activeLayout = activeLayoutAt(layoutSegments, outTime);
  const layoutName = activeLayout?.layout ?? "fit_blur";
  const isCrop = layoutName === "face_crop" || layoutName === "gameplay_full";

  const activeParams = activeLayout?.params ?? EMPTY_PARAMS;
  const splitPeople = useMemo(() => shownPeople(layoutName, activeParams), [layoutName, activeParams]);
  const isSplit = splitPeople.length > 0;

  const isFacecamLayout = FACECAM_LAYOUT_SET.has(layoutName);
  const bgRecord = effectiveStyle?.background as Record<string, unknown> | undefined;
  const solidColor =
    layoutName === "fit_solid"
      ? typeof activeParams.color === "string"
        ? activeParams.color
        : typeof bgRecord?.color === "string"
          ? bgRecord.color
          : undefined
      : undefined;
  const videoWrapRef = useRef<HTMLDivElement | null>(null);
  const dragOverlayRef = useRef<{
    id: string; pointerId: number; startClientX: number; startClientY: number; startX: number; startY: number; moved: boolean;
  } | null>(null);
  const fontsQuery = useFonts();
  const effPreview = useMemo(
    () => (effectiveStyle ? previewStyleFromEffective(effectiveStyle, fontsQuery.data, outputCanvas) : null),
    [effectiveStyle, fontsQuery.data, outputCanvas],
  );
  const styleObj = effectiveStyle ?? EMPTY_PARAMS;
  const linesForTitle = useMemo(() => readSubtitleLines(subtitles), [subtitles]);
  const segList = useMemo(
    () => (Array.isArray(layoutSegments) ? (layoutSegments as ReadonlyArray<Record<string, unknown>>) : []),
    [layoutSegments],
  );
  const panelScene = usePanelScene({
    title: hookText, marks: hookMarks,
    language: titleLanguage({ subtitles: linesForTitle }, { language: null, captionLanguages: captionLanguages ?? undefined }),
    style: styleObj, segments: segList, canvas: outputCanvas, sourceLabel: sourceLabelText, logo,
  });
  const framing = useStageFraming({ layout: layoutName, params: activeParams, sourceSize: playback.sourceSize, outputCanvas: panelScene.area });
  const showBlur = (!isCrop && !isSplit) || framing.needsBlur;
  useEffect(() => {
    if (!isPlaying && showBlur) drawBlurBackdrop(blurCanvasRef.current, videoRef.current);
  }, [isPlaying, showBlur, playback.sourceSize, panelScene.area.width, panelScene.area.height, blurCanvasRef, videoRef]);
  const sourceStyle = useMemo(() => {
    if (!effectiveStyle) return null;
    const base = readSourceLabel(effectiveStyle);
    const auto = panelScene.corners.source;
    return auto && base.x === null && base.y === null ? { ...base, x: auto[0] / outputCanvas.width, y: auto[1] / outputCanvas.height } : base;
  }, [effectiveStyle, panelScene.corners.source, outputCanvas.width, outputCanvas.height]);
  const resolvedHookStyle = effPreview ? effPreview.hook : hookStyle;
  const resolvedSubStyle = effPreview ? effPreview.subtitle : subtitleStyle;

  usePreviewFonts([effPreview?.fontFamily, effPreview?.hook.fontFamily, effPreview?.subtitle.highlightFont, ...panelScene.fonts]);

  const activeSubLine = useMemo(
    () => (resolvedSubStyle?.enabled !== false ? activeSubtitleLineAt(subtitles, outTime) : null),
    [resolvedSubStyle?.enabled, subtitles, outTime],
  );
  const languageMode = readLanguageMode(effectiveStyle);
  const subtitleLanguage =
    activeSubLine && captionLanguages ? shownLanguage(activeSubLine, languageMode, captionLanguages) : null;
  const labelLanguage = captionLanguages
    ? clipCaptionLanguage(languageMode, captionLanguages)
    : null;
  const subtitleText =
    resolvedSubStyle?.enabled !== false ? (activeSubLine?.text ?? activeSubtitleAt(subtitles, outTime)) : null;

  const applyLayout = async (kind: "full" | "face") => {
    setActionError(null);
    setLayoutSaving(true);
    try {
      if (saveLayoutVia) {
        await saveLayoutVia((latest) => {
          const latestPieces = normalizeClipPieces(latest.pieces, latest.project_id ?? "");
          const latestDuration = latestPieces.reduce((acc, p) => acc + Math.max(0, p.end - p.start), 0);
          return keepSavedNames(latest.layout_segments, wholeClipLayout(kind, latest.layout_segments, latestDuration));
        });
      } else {
        const nextSegments = keepSavedNames(layoutSegments, wholeClipLayout(kind, layoutSegments, totalDuration));
        await layoutMutation.mutateAsync({
          clipId,
          layoutSegments: nextSegments,
        });
      }
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : "Gagal mengubah tata letak klip.");
    } finally {
      setLayoutSaving(false);
    }
  };

  const hasUserOverride =
    Array.isArray(layoutSegments) &&
    layoutSegments.some(
      (s) => Boolean(s && typeof s === "object" && (s as { user_override?: unknown }).user_override === true),
    );
  const canRestoreAuto = hasUserOverride && Array.isArray(autoLayoutSegments) && autoLayoutSegments.length > 0;

  const restoreAutoLayout = async () => {
    if (!Array.isArray(autoLayoutSegments) || autoLayoutSegments.length === 0) return;
    setActionError(null);
    setLayoutSaving(true);
    try {
      if (saveLayoutVia) {
        await saveLayoutVia((latest) => {
          const auto = latest.auto_layout_segments;
          return Array.isArray(auto) && auto.length > 0 ? keepSavedNames(latest.layout_segments, auto) : null;
        });
      } else {
        await layoutMutation.mutateAsync({
          clipId,
          layoutSegments: keepSavedNames(layoutSegments, autoLayoutSegments),
        });
      }
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : "Gagal mengembalikan tata letak otomatis.");
    } finally {
      setLayoutSaving(false);
    }
  };

  const moveSubtitlesUp = async (offsetY: number) => {
    setActionError(null);
    try {
      await offsetMutation.mutateAsync({ projectId, offsetY });
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : "Gagal menggeser subtitel.");
    }
  };

  const transcriptQuery = useProjectTranscript(projectId, true);
  const matchedSentences = useMemo(
    () => extractClipSentences(transcriptQuery.data, normalizedPieces),
    [transcriptQuery.data, normalizedPieces],
  );

  useEffect(() => {
    if (!playerCommand) return;
    if (playerCommand.seq === prevCommandSeqRef.current) return;
    prevCommandSeqRef.current = playerCommand.seq;
    if (playerCommand.kind === "toggle") {
      handleTogglePlayPause();
    } else if (playerCommand.kind === "seekBy") {
      handleSeekBy(playerCommand.deltaSec ?? 0);
    } else if (playerCommand.kind === "toggleLoop") {
      setLooping((v) => !v);
    } else if (playerCommand.kind === "playFrom") {
      handleSeekTo(playerCommand.atSec ?? 0, true);
    } else if (playerCommand.kind === "seek") {
      handleSeekTo(playerCommand.atSec ?? 0, false);
    }
  });

  if (!activeSegment) {
    return (
      <div className="clip-source-player">
        <p className="key-footnote">Rentang cuplikan video tidak tersedia.</p>
      </div>
    );
  }

  const wrapStyle: CSSProperties & { "--canvas-ratio": string } = {
    aspectRatio: `${outputCanvas.width} / ${outputCanvas.height}`,
    "--canvas-ratio": String(outputCanvas.width / outputCanvas.height),
  };

  return (
    <CanvasProvider value={outputCanvas}>
    <div
      className="clip-source-player"
      onClick={(e) => e.stopPropagation()}
      role="region"
      aria-label="Pemutar cuplikan sumber"
    >
      <div className="clip-source-head">
        <span className="caps clip-source-badge">
          {`Pratinjau ${outputCanvas.id}: perkiraan hasil akhir`}
        </span>
        {segments.length > 1 ? (
          <span className="tabular key-footnote">
            {`Bagian ${segmentIndex + 1}/${segments.length}`}
          </span>
        ) : null}
        {onClose ? (
          <button type="button" className="link-act is-sub" onClick={onClose}>
            Tutup pratinjau
          </button>
        ) : null}
      </div>

      <div className="clip-source-stage">
        <div
          ref={videoWrapRef}
          className={`clip-source-video-wrap${isCrop ? " is-crop" : " is-fit"}`}
          style={wrapStyle}
          data-layout={layoutName}
        >
          <PictureArea top={panelScene.top} canvas={outputCanvas}>
          {showBlur ? (
            <canvas
              ref={blurCanvasRef}
              className={`clip-source-backdrop${layoutName === "fit_solid" ? " is-solid" : ""}`}
              style={solidColor ? { backgroundColor: solidColor } : undefined}
              width={48}
              height={Math.round((48 * panelScene.area.height) / panelScene.area.width)}
              aria-hidden="true"
            />
          ) : null}
          <video
            ref={videoRef}
            className="clip-source-video"
            style={framing.videoStyle}
            preload="metadata"
            playsInline
            {...videoProps}
          />
          {isSplit ? (
            <PeopleSplitLayer
              videoRef={videoRef}
              people={splitPeople}
              sourceSize={playback.sourceSize}
              outputCanvas={panelScene.area}
              playing={isPlaying}
              filter={null}
            />
          ) : null}
          </PictureArea>
          {panelScene.panel ? (
            <TitlePanelLayer layout={panelScene.panel} panel={panelScene.panelStyle} markRanges={panelScene.markRanges} canvas={outputCanvas} />
          ) : null}
          <NameLabelLayer spans={panelScene.spans} time={outTime} style={panelScene.nameLabelStyle} minY={panelScene.corners.firstNameMinY} canvas={outputCanvas} />

          {!panelScene.panel && hookVisibleAt(resolvedHookStyle, outTime) && hookText.trim() ? (() => {
            const lines = readSubtitleLines(subtitles);
            const languages = { language: null, captionLanguages: captionLanguages ?? undefined };
            const markedTitle = titleMarks(
              hookText, hookMarks, resolvedHookStyle.markColor, titleLanguage({ subtitles: lines }, languages),
            );
            const wrapped = effPreview ? wrapText(hookText, hookMaxWidth(effPreview.hook.assSize, outputCanvas)) : hookText;
            const hkRects = effPreview?.hook.box.enabled
              ? centeredBoxRects(wrapped.split("\n"), effPreview.hook.fontFamily, effPreview.hook.assSize, outputCanvas.width / 2, outputCanvas.height / 2, effPreview.hook.box, effPreview.hook.box.width, outputCanvas)
              : [];
            return (
              <div
                className="clip-hook-overlay"
                aria-hidden="true"
                style={{
                  ...(effPreview
                    ? {
                        ...anchorPositionStyle(effPreview.hook.anchor, effPreview.hook.offsetPct),
                        ...hookTextStyle(effPreview.hook, effPreview.hook.fontFamily, outputCanvas),
                      }
                    : {
                        top: `${resolvedHookStyle.topPct}%`,
                        color: resolvedHookStyle.color,
                        textShadow: buildHookTextShadow(
                          resolvedHookStyle.outlineColor,
                          resolvedHookStyle.outlineWidthPx,
                        ),
                      }),
                }}
              >
                {effPreview && hkRects.length > 0 ? <TextBoxLayer rects={hkRects} box={effPreview.hook.box} local /> : null}
                <span style={{ position: "relative", zIndex: 1 }}>
                  <TextEffects effects={effPreview ? toTextEffectStyle(effPreview.hook) : null}>
                    <MarkedText text={wrapped} marks={markedTitle} />
                  </TextEffects>
                </span>
              </div>
            );
          })() : null}

          {subtitleText && resolvedSubStyle ? (() => {
            const subLineObj = activeSubLine
              ? { ...activeSubLine, id: activeSubLine.id ?? 0, words: activeSubLine.words ?? [] }
              : null;
            const look = effPreview && subLineObj
              ? resolveCaptionLook(
                  effPreview,
                  subLineObj,
                  keywordsBefore(readSubtitleLines(subtitles), subLineObj.id, languageMode),
                  languageMode,
                )
              : null;
            const subBoxInfo = look && subLineObj
              ? resolveStageSubtitleBox(subLineObj, look, languageMode, subtitleLanguage, outputCanvas)
              : null;
            return (
              <>
                {effPreview && subBoxInfo ? (
                  <TextBoxLayer rects={subBoxInfo.rects} box={effPreview.subtitle.box} style={{ zIndex: 3 }} />
                ) : null}
                <div
                  className="clip-subtitle-overlay"
                  data-testid="clip-subtitle-overlay"
                  style={{
                    ...(subBoxInfo
                      ? { top: `${subBoxInfo.topPct}%`, bottom: "auto", left: "0%", right: "0%" }
                      : {
                          ...(effPreview
                            ? anchorPositionStyle(effPreview.subtitle.anchor, effPreview.subtitle.offsetPct)
                            : { bottom: `${resolvedSubStyle.bottomPct}%` }),
                          left: `${subtitleMarginPct(outputCanvas)}%`,
                          right: `${subtitleMarginPct(outputCanvas)}%`,
                          textWrap: "balance",
                        }),
                    ...(effPreview ? { fontFamily: effPreview.fontFamily } : {}),
                    color: activeSubLine?.color ?? resolvedSubStyle.color,
                    fontSize: `${resolvedSubStyle.fontPct}cqh`,
                    lineHeight: `${effPreview ? effPreview.subtitle.lineHeightPct : resolvedSubStyle.fontPct}cqh`,
                    textTransform: resolvedSubStyle.uppercase ? "uppercase" : undefined,
                    textShadow:
                      resolvedSubStyle.outlineWidthPx > 0
                        ? buildHookTextShadow(resolvedSubStyle.outlineColor, resolvedSubStyle.outlineWidthPx)
                        : undefined,
                  }}
                >
                  {effPreview && subLineObj && look ? (
                    <StageCaption
                      line={subLineObj}
                      // Drawn without motion, but animated captions wrap, place and color their text differently.
                      clipAnimation={effPreview.subtitle.animation}
                      outTime={outTime}
                      style={{
                        fontFamily: effPreview.fontFamily,
                        size: effPreview.subtitle.assSize,
                        color: look.preview.subtitle.color,
                        highlightColor: effPreview.subtitle.highlightColor,
                        mode: effPreview.subtitle.mode,
                        uppercase: effPreview.subtitle.uppercase,
                        languageMode,
                      }}
                      language={subtitleLanguage}
                      reducedMotion={true}
                      boxed={subBoxInfo !== null}
                      emphasis={look.emphasis}
                      keyword={look.keyword}
                      effects={toTextEffectStyle(effPreview.subtitle)}
                    />
                  ) : (
                    <TextEffects effects={effPreview ? toTextEffectStyle(effPreview.subtitle) : null} block>
                      {subtitleText}
                    </TextEffects>
                  )}
                </div>
              </>
            );
          })() : null}

          {Array.isArray(overlays)
            ? overlays
                .filter(
                  (o) =>
                    o.type === "label" &&
                    outTime >= o.start &&
                    outTime <= o.end &&
                    Boolean((o.text ?? "").trim()),
                )
                .map((o) => {
                  const isSelected = o.id === selectedOverlayId;
                  const lblFamily = effPreview?.fontFamily ?? "Montserrat ExtraBold";
                  const lblData = labelBoxData(o, lblFamily, labelLanguage, outputCanvas);
                  const lblText = lblData ? lblData.wrappedText : (o.text ?? "");

                  const deltaPos = (
                    drag: NonNullable<typeof dragOverlayRef.current>,
                    clientX: number,
                    clientY: number,
                  ) => {
                    const rect = videoWrapRef.current?.getBoundingClientRect();
                    if (!rect || rect.width <= 0 || rect.height <= 0) {
                      return { x: drag.startX, y: drag.startY };
                    }
                    const dx = (clientX - drag.startClientX) / rect.width;
                    const dy = (clientY - drag.startClientY) / rect.height;
                    return {
                      x: clamp01(drag.startX + dx),
                      y: clamp01(drag.startY + dy),
                    };
                  };

                  return (
                    <div
                      key={o.id}
                      role={isSelected ? "button" : undefined}
                      tabIndex={isSelected ? 0 : undefined}
                      aria-label={isSelected ? `Label: ${o.text ?? ""}` : undefined}
                      className={`clip-label-overlay${isSelected ? " is-selected" : ""}`}
                      style={{
                        left: `${o.x * 100}%`,
                        top: `${o.y * 100}%`,
                        transform: `translate(-50%, -50%) rotate(${-o.rotation}deg)`,
                        ...labelTextStyle(o, lblFamily, effPreview?.emScale ?? DEFAULT_ASS_EM_SCALE, lblData !== null, outputCanvas),
                      }}
                      onPointerDown={
                        isSelected && onOverlayMove
                          ? (e) => {
                              e.preventDefault();
                              e.currentTarget.focus();
                              dragOverlayRef.current = {
                                id: o.id,
                                pointerId: e.pointerId,
                                startClientX: e.clientX,
                                startClientY: e.clientY,
                                startX: o.x,
                                startY: o.y,
                                moved: false,
                              };
                              try {
                                e.currentTarget.setPointerCapture(e.pointerId);
                              } catch {
                                // ignore in jsdom
                              }
                            }
                          : undefined
                      }
                      onPointerMove={
                        isSelected && onOverlayMove
                          ? (e) => {
                              const drag = dragOverlayRef.current;
                              if (!drag || drag.id !== o.id || drag.pointerId !== e.pointerId) return;
                              if (e.clientX !== drag.startClientX || e.clientY !== drag.startClientY) {
                                drag.moved = true;
                              }
                              if (!drag.moved) return;
                              const pos = deltaPos(drag, e.clientX, e.clientY);
                              onOverlayMove(o.id, pos.x, pos.y, false);
                            }
                          : undefined
                      }
                      onPointerUp={
                        isSelected && onOverlayMove
                          ? (e) => {
                              const drag = dragOverlayRef.current;
                              if (!drag || drag.id !== o.id || drag.pointerId !== e.pointerId) return;
                              dragOverlayRef.current = null;
                              if (!drag.moved) return;
                              const pos = deltaPos(drag, e.clientX, e.clientY);
                              onOverlayMove(o.id, pos.x, pos.y, true);
                            }
                          : undefined
                      }
                      onPointerCancel={
                        isSelected && onOverlayMove
                          ? (e) => {
                              const drag = dragOverlayRef.current;
                              if (drag && drag.id === o.id && drag.pointerId === e.pointerId) {
                                dragOverlayRef.current = null;
                                if (drag.moved) {
                                  onOverlayMove(o.id, drag.startX, drag.startY, false);
                                }
                              }
                            }
                          : undefined
                      }
                      onLostPointerCapture={
                        isSelected && onOverlayMove
                          ? (e) => {
                              const drag = dragOverlayRef.current;
                              if (drag && drag.id === o.id && drag.pointerId === e.pointerId) {
                                dragOverlayRef.current = null;
                                if (drag.moved) {
                                  onOverlayMove(o.id, drag.startX, drag.startY, false);
                                }
                              }
                            }
                          : undefined
                      }
                      onKeyDown={
                        isSelected && onOverlayMove
                          ? (e) => {
                              const step = e.shiftKey ? 0.05 : 0.01;
                              let dx = 0;
                              let dy = 0;
                              if (e.key === "ArrowLeft") dx = -step;
                              else if (e.key === "ArrowRight") dx = step;
                              else if (e.key === "ArrowUp") dy = -step;
                              else if (e.key === "ArrowDown") dy = step;
                              else return;
                              e.preventDefault();
                              onOverlayMove(o.id, dx, dy, false, {
                                debounce: true,
                                delta: true,
                              });
                            }
                          : undefined
                      }
                    >
                      {lblData ? <TextBoxLayer rects={lblData.rects} box={lblData.box} local /> : null}
                      <span style={{ position: "relative", zIndex: 1 }}>{lblText}</span>
                    </div>
                  );
                })
            : null}

          {logo && logo.url ? (
            <img
              src={logo.url}
              alt="Logo klip"
              className="clip-logo-overlay"
              style={{
                ...logoAnchorStyle(logo.anchor, outputCanvas, panelScene.corners.logoTop),
                width: `${(logo.size / outputCanvas.width) * 100}%`,
                opacity: logo.opacity,
              }}
            />
          ) : null}
          {sourceStyle ? (
            <StageSourceLabel
              text={sourceLabelText}
              style={sourceStyle}
              outTime={outTime}
              durationS={totalDuration}
              reducedMotion={true}
            />
          ) : null}
        </div>

        {isFacecamLayout ? (
          <p className="key-footnote">
            Pratinjau kira-kira; susunan facecam terlihat setelah render.
          </p>
        ) : null}

        <div className="clip-layout-row">
          <span className="key-footnote">{`Tata letak saat ini: ${layoutLabel(layoutName)}`}</span>
          <span className="clip-layout-actions" role="group" aria-label="Tata letak seluruh klip">
            <button
              type="button"
              className="link-act is-sub"
              disabled={layoutDisabled || layoutMutation.isPending || layoutSaving}
              onClick={() => void applyLayout("full")}
            >
              Penuh
            </button>
            <button
              type="button"
              className="link-act is-sub"
              disabled={layoutDisabled || layoutMutation.isPending || layoutSaving}
              onClick={() => void applyLayout("face")}
            >
              Wajah
            </button>
            {canRestoreAuto ? (
              <button
                type="button"
                className="link-act is-sub"
                disabled={layoutDisabled || layoutMutation.isPending || layoutSaving}
                onClick={() => void restoreAutoLayout()}
              >
                Kembalikan otomatis
              </button>
            ) : null}
          </span>
        </div>

        {burnedQuery.data?.detected ? (
          <div className="clip-burned-note" role="status">
            <span className="key-footnote">
              {`Video sumber sudah punya subtitel tertanam di ${Math.round((burnedQuery.data.band_top ?? 0) * 100)}–${Math.round((burnedQuery.data.band_bottom ?? 0) * 100)}% tinggi bingkai. `}
              {burnedQuery.data.overlaps_current
                ? "Subtitel Kliplah bisa menimpanya pada tata letak Wajah."
                : "Subtitel Kliplah sudah berada di atasnya."}
            </span>
            {burnedQuery.data.overlaps_current ? (
              <button
                type="button"
                className="link-act"
                disabled={offsetMutation.isPending}
                onClick={() => void moveSubtitlesUp(burnedQuery.data.suggested_offset_y)}
              >
                Geser subtitel ke atas
              </button>
            ) : null}
          </div>
        ) : null}

        {actionError ? (
          <p className="clip-hook-error" role="alert">
            {actionError}
          </p>
        ) : null}

        <div className="clip-source-controls">
          {!isEnded ? (
            <button ref={playButtonRef} type="button" className="btn-outline clip-source-play" onClick={handleTogglePlayPause}>
              {isPlaying ? "Jeda (Spasi)" : "Putar (Spasi)"}
            </button>
          ) : (
            <button type="button" className="btn-outline clip-source-play" onClick={handleReplay}>
              Putar ulang
            </button>
          )}
          <span className="tabular key-footnote">
            {`${formatSecShort(outTime)} / ${formatSecShort(totalDuration)}`}
          </span>
          <span className="tabular key-footnote">
            {`${formatSecShort(activeSegment.sourceStart)}–${formatSecShort(activeSegment.sourceEnd)}`}
          </span>
          <button
            type="button"
            className={`btn-outline${looping ? " is-active" : ""}`}
            aria-pressed={looping}
            onClick={() => setLooping((v) => !v)}
          >
            Ulang
          </button>
          <span className="clip-rate-group" role="group" aria-label="Kecepatan">
            {PLAYBACK_RATES.map((rate) => {
              const active = prefs.rate === rate;
              const label = rate === 1.5 ? "1,5x" : `${rate}x`;
              return (
                <button
                  key={rate}
                  type="button"
                  className={`btn-outline${active ? " is-active" : ""}`}
                  aria-pressed={active}
                  onClick={() => updatePrefs({ ...prefs, rate })}
                >
                  {label}
                </button>
              );
            })}
          </span>
          <button
            type="button"
            className="btn-outline"
            aria-pressed={prefs.muted}
            onClick={() => updatePrefs({ ...prefs, muted: !prefs.muted })}
          >
            {prefs.muted ? "Suara" : "Bisu"}
          </button>
          <input
            type="range"
            className="clip-volume-slider"
            aria-label="Volume"
            min={0}
            max={100}
            value={Math.round((prefs.muted ? 0 : prefs.volume) * 100)}
            onChange={(e) => {
              const nextVol = Math.min(1, Math.max(0, Number(e.target.value) / 100));
              updatePrefs({ ...prefs, volume: nextVol, muted: nextVol === 0 });
            }}
          />
          {resolvedHookStyle.enabled && hookText.trim() ? (
            <span className="key-footnote">
              {resolvedHookStyle.durationSec === "full"
                ? "Hook tampil sepanjang klip"
                : `Hook tampil ${resolvedHookStyle.durationSec} detik pertama`}
            </span>
          ) : null}
        </div>

        {mediaError ? (
          <p className="clip-hook-error" role="alert">
            {mediaError}
          </p>
        ) : null}
      </div>

      {trimSlot}

      <div className="clip-transcript-box" aria-label="Transkrip cuplikan">
        <div className="caps hook-picker-label">Transkrip cuplikan sumber</div>
        {transcriptQuery.isLoading ? (
          <LoadingRule label="Memuat transkrip" />
        ) : transcriptQuery.isError ? (
          <p className="key-footnote">Transkrip sumber tidak tersedia untuk klip ini.</p>
        ) : matchedSentences.length === 0 ? (
          <p className="key-footnote">Tidak ada kalimat transkrip pada rentang klip ini.</p>
        ) : (
          <ul className="clip-transcript-list">
            {matchedSentences.map((sentence) => (
              <li key={sentence.i} className="clip-transcript-item">
                <span className="tabular clip-transcript-time">{formatSecShort(sentence.start)}</span>
                <span>{sentence.text}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
    </CanvasProvider>
  );
}
