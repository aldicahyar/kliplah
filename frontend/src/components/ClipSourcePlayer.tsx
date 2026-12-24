import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ApiError } from "../api/client";
import { LoadingRule } from "./LoadingRule";
import { useUpdateClipLayout, type ClipWithStyleOut } from "../api/clips";
import { useBurnedSubtitles, useProjectTranscript, useSetSubtitleOffset } from "../api/projects";
import { useFonts } from "../api/system";
import {
  activeLayoutAt,
  activeSubtitleAt,
  activeSubtitleLineAt,
  buildHookTextShadow,
  cropObjectPositionPct,
  DEFAULT_ASS_EM_SCALE,
  extractClipSentences,
  hookVisibleAt,
  layoutLabel,
  normalizeClipPieces,
  previewStyleFromEffective,
  SUBTITLE_MARGIN_PCT,
  wholeClipLayout,
  type HookOverlayStyle,
  type SubtitleOverlayStyle,
} from "../lib/clipPreview";
import { TextBoxLayer, resolveStageSubtitleBox } from "../editor/stage/TextBoxLayer";
import { StageCaption } from "../editor/stage/StageCaption";
import { TextShadow } from "../editor/stage/TextShadow";
import { resolveEmphasis } from "../editor/emphasis";
import {
  anchorPositionStyle,
  hookTextStyle,
  labelBoxData,
  labelTextStyle,
} from "../editor/stage/textOverlayStyle";
import {
  clipCaptionLanguage,
  readLanguageMode,
  textLanguage,
  type CaptionLanguages,
} from "../editor/captionLanguage";
import { CANVAS_CENTER_X_PX, CANVAS_CENTER_Y_PX, centeredBoxRects } from "../editor/textBox";
import { ensureFontLoaded } from "../lib/fontLoader";
import type { Overlay } from "../lib/overlayEdit";
import { PLAYBACK_RATES } from "../lib/playerPrefs";
import { useClipPlayback } from "../lib/useClipPlayback";
import { hookMaxWidth, wrapText } from "../lib/wrapText";

export interface PlayerCommand {
  seq: number;
  kind: "toggle" | "seekBy" | "toggleLoop" | "playFrom" | "seek";
  deltaSec?: number;
  atSec?: number;
}

export interface ClipSourcePlayerProps {
  clipId: string;
  projectId: string;
  pieces: unknown;
  projectRanges: number[][] | null | undefined;
  hookText: string;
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
  fontUrl?: string;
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
  onClose?: () => void;
}

const LOGO_MARGIN_PX = 48;
const FACECAM_LAYOUT_SET = new Set(["facecam_gameplay", "gameplay_full", "facecam_full"]);

function clamp01(n: number): number {
  return Math.round(Math.max(0, Math.min(1, n)) * 10000) / 10000;
}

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
  pieces,
  projectRanges,
  hookText,
  hookStyle,
  layoutSegments,
  autoLayoutSegments,
  subtitles,
  subtitleStyle,
  effectiveStyle,
  captionLanguages = null,
  fontUrl,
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
    videoAspect,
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

  const activeLayout = activeLayoutAt(layoutSegments, outTime);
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
  const bgRecord = effectiveStyle?.background as Record<string, unknown> | undefined;
  const solidColor =
    layoutName === "fit_solid"
      ? typeof activeLayout?.params?.color === "string"
        ? (activeLayout.params.color as string)
        : typeof bgRecord?.color === "string"
          ? bgRecord.color
          : undefined
      : undefined;
  const videoWrapRef = useRef<HTMLDivElement | null>(null);
  const dragOverlayRef = useRef<{
    id: string;
    pointerId: number;
    startClientX: number;
    startClientY: number;
    startX: number;
    startY: number;
    moved: boolean;
  } | null>(null);
  const cropX = typeof activeLayout?.params?.x === "number" ? (activeLayout.params.x as number) : 0.5;
  const cropZoom =
    typeof activeLayout?.params?.zoom === "number" && (activeLayout.params.zoom as number) > 1
      ? (activeLayout.params.zoom as number)
      : 1;
  const fontsQuery = useFonts();
  const effPreview = useMemo(
    () => (effectiveStyle ? previewStyleFromEffective(effectiveStyle, fontsQuery.data) : null),
    [effectiveStyle, fontsQuery.data],
  );
  const resolvedHookStyle = effPreview ? effPreview.hook : hookStyle;
  const resolvedSubStyle = effPreview ? effPreview.subtitle : subtitleStyle;

  useEffect(() => {
    if (effPreview?.fontFamily && fontUrl) {
      void ensureFontLoaded(effPreview.fontFamily, fontUrl);
    }
  }, [effPreview?.fontFamily, fontUrl]);

  const activeSubLine = useMemo(
    () => (resolvedSubStyle?.enabled !== false ? activeSubtitleLineAt(subtitles, outTime) : null),
    [resolvedSubStyle?.enabled, subtitles, outTime],
  );
  const subtitleLanguage =
    activeSubLine && captionLanguages ? textLanguage(activeSubLine, captionLanguages) : null;
  const labelLanguage = captionLanguages
    ? clipCaptionLanguage(readLanguageMode(effectiveStyle), captionLanguages)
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
          return wholeClipLayout(kind, latest.layout_segments, latestDuration);
        });
      } else {
        const nextSegments = wholeClipLayout(kind, layoutSegments, totalDuration);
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
          return Array.isArray(auto) && auto.length > 0 ? auto : null;
        });
      } else {
        await layoutMutation.mutateAsync({
          clipId,
          layoutSegments: autoLayoutSegments,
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

  return (
    <div
      className="clip-source-player"
      onClick={(e) => e.stopPropagation()}
      role="region"
      aria-label="Pemutar cuplikan sumber"
    >
      <div className="clip-source-head">
        <span className="caps clip-source-badge">
          Pratinjau 9:16 — perkiraan hasil akhir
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
          data-layout={layoutName}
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

          {hookVisibleAt(resolvedHookStyle, outTime) && hookText.trim() ? (() => {
            const wrapped = effPreview ? wrapText(hookText, hookMaxWidth(effPreview.hook.assSize)) : hookText;
            const hkRects = effPreview?.hook.box.enabled
              ? centeredBoxRects(wrapped.split("\n"), effPreview.fontFamily, effPreview.hook.assSize, CANVAS_CENTER_X_PX, CANVAS_CENTER_Y_PX, effPreview.hook.box)
              : [];
            return (
              <div
                className="clip-hook-overlay"
                aria-hidden="true"
                style={{
                  ...(effPreview
                    ? {
                        ...anchorPositionStyle(effPreview.hook.anchor, effPreview.hook.offsetPct),
                        ...hookTextStyle(effPreview.hook, effPreview.fontFamily),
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
                  <TextShadow shadow={effPreview?.hook.shadow ?? null}>{wrapped}</TextShadow>
                </span>
              </div>
            );
          })() : null}

          {subtitleText && resolvedSubStyle ? (() => {
            const subLineObj = activeSubLine
              ? { id: 0, start: activeSubLine.start, end: activeSubLine.end, text: activeSubLine.text, words: activeSubLine.words ?? [], edited: activeSubLine.edited }
              : null;
            const subAnimation = activeSubLine?.animation ?? effPreview?.subtitle.animation;
            const emphasis = effPreview && subAnimation ? resolveEmphasis(effPreview.subtitle, subAnimation) : null;
            const subBoxInfo = effPreview && subLineObj
              ? resolveStageSubtitleBox(subLineObj, effPreview, "target", subtitleLanguage, emphasis)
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
                          left: `${SUBTITLE_MARGIN_PCT}%`,
                          right: `${SUBTITLE_MARGIN_PCT}%`,
                          textWrap: "balance",
                        }),
                    ...(effPreview ? { fontFamily: effPreview.fontFamily } : {}),
                    color: resolvedSubStyle.color,
                    fontSize: `${resolvedSubStyle.fontPct}cqh`,
                    lineHeight: `${effPreview ? effPreview.subtitle.lineHeightPct : resolvedSubStyle.fontPct}cqh`,
                    textTransform: resolvedSubStyle.uppercase ? "uppercase" : undefined,
                    textShadow:
                      resolvedSubStyle.outlineWidthPx > 0
                        ? buildHookTextShadow(resolvedSubStyle.outlineColor, resolvedSubStyle.outlineWidthPx)
                        : undefined,
                  }}
                >
                  {effPreview && subLineObj && subBoxInfo ? (
                    <StageCaption
                      line={subLineObj}
                      clipAnimation={{ mode: "none", type: "pop" }}
                      outTime={outTime}
                      style={{
                        fontFamily: effPreview.fontFamily,
                        size: effPreview.subtitle.assSize,
                        color: effPreview.subtitle.color,
                        highlightColor: effPreview.subtitle.highlightColor,
                        mode: effPreview.subtitle.mode,
                        uppercase: effPreview.subtitle.uppercase,
                        languageMode: "target",
                      }}
                      language={subtitleLanguage}
                      reducedMotion={true}
                      boxed={true}
                      emphasis={emphasis}
                      shadow={effPreview.subtitle.shadow}
                    />
                  ) : (
                    <TextShadow shadow={effPreview?.subtitle.shadow ?? null} block>
                      {effPreview?.subtitle.mode === "highlight_word" &&
                        activeSubLine?.words &&
                        activeSubLine.words.length > 0 &&
                        !activeSubLine.words.some((w) => w.approx)
                        ? activeSubLine.words.map((w, idx) => {
                            const nextStart = activeSubLine.words![idx + 1]?.start ?? activeSubLine.end;
                            const isWordActive = outTime >= w.start && outTime < nextStart;
                            return (
                              <span
                                key={`${idx}-${w.w}`}
                                style={isWordActive ? { color: effPreview.subtitle.highlightColor } : undefined}
                              >
                                {idx > 0 ? ` ${w.w}` : w.w}
                              </span>
                            );
                          })
                        : subtitleText}
                    </TextShadow>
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
                  const lblData = labelBoxData(o, lblFamily, labelLanguage);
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
                        ...labelTextStyle(o, lblFamily, effPreview?.emScale ?? DEFAULT_ASS_EM_SCALE, lblData !== null),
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
                ...logoAnchorStyle(logo.anchor),
                width: `${(logo.size / 1080) * 100}%`,
                opacity: logo.opacity,
              }}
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
  );
}
