import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ApiError } from "../api/client";
import { LoadingRule } from "./LoadingRule";
import { useUpdateClipLayout, type ClipWithStyleOut } from "../api/clips";
import { useBurnedSubtitles, useProjectTranscript, useSetSubtitleOffset } from "../api/projects";
import {
  activeLayoutAt,
  activeSubtitleAt,
  activeSubtitleLineAt,
  buildHookTextShadow,
  cropObjectPositionPct,
  extractClipSentences,
  hookVisibleAt,
  layoutLabel,
  locateOutputTime,
  normalizeClipPieces,
  outputTimeAt,
  previewStyleFromEffective,
  resolvePiecePlaybackSegments,
  wholeClipLayout,
  type HookOverlayStyle,
  type PreviewAnchor,
  type PreviewBoxStyle,
  type SubtitleOverlayStyle,
} from "../lib/clipPreview";
import { ensureFontLoaded } from "../lib/fontLoader";
import {
  PLAYBACK_RATES,
  readPlayerPrefs,
  writePlayerPrefs,
  type PlayerPrefs,
} from "../lib/playerPrefs";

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
  onClose?: () => void;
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
  fontUrl,
  durationSec,
  playerCommand = null,
  trimSlot = null,
  autoPlay = true,
  onTimeChange,
  saveLayoutVia,
  layoutDisabled = false,
  onClose,
}: ClipSourcePlayerProps) {
  const normalizedPieces = useMemo(
    () => normalizeClipPieces(pieces, projectId),
    [pieces, projectId],
  );
  const segments = useMemo(
    () => resolvePiecePlaybackSegments(normalizedPieces, projectRanges),
    [normalizedPieces, projectRanges],
  );

  const [segmentIndex, setSegmentIndex] = useState(0);
  const [isPlaying, setIsPlaying] = useState(autoPlay);
  const [isEnded, setIsEnded] = useState(false);
  const [looping, setLooping] = useState(false);
  const [prefs, setPrefs] = useState<PlayerPrefs>(() => readPlayerPrefs());
  const [mediaError, setMediaError] = useState<string | null>(null);
  const [outTime, setOutTime] = useState(0);
  const [videoAspect, setVideoAspect] = useState(16 / 9);
  const [actionError, setActionError] = useState<string | null>(null);
  const [layoutSaving, setLayoutSaving] = useState(false);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const blurCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const ctxCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const ctxRef = useRef<CanvasRenderingContext2D | null>(null);
  const layoutMutation = useUpdateClipLayout();
  const offsetMutation = useSetSubtitleOffset();
  const burnedQuery = useBurnedSubtitles(projectId, true);
  const playButtonRef = useRef<HTMLButtonElement | null>(null);
  const shouldAutoPlayRef = useRef(true);
  const pendingSeekTimeRef = useRef<number | null>(null);
  const prevCommandSeqRef = useRef<number | null>(playerCommand?.seq ?? null);

  useEffect(() => {
    playButtonRef.current?.focus({ preventScroll: true });
  }, [clipId]);

  const activeSegment = segments[segmentIndex] ?? segments[0] ?? null;
  const activeLayout = activeLayoutAt(layoutSegments, outTime);
  const layoutName = activeLayout?.layout ?? "fit_blur";
  const isCrop = layoutName === "face_crop";
  const cropX = typeof activeLayout?.params?.x === "number" ? (activeLayout.params.x as number) : 0.5;
  const cropZoom =
    typeof activeLayout?.params?.zoom === "number" && (activeLayout.params.zoom as number) > 1
      ? (activeLayout.params.zoom as number)
      : 1;
  const effPreview = useMemo(
    () => (effectiveStyle ? previewStyleFromEffective(effectiveStyle) : null),
    [effectiveStyle],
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
  const subtitleText =
    resolvedSubStyle?.enabled !== false ? (activeSubLine?.text ?? activeSubtitleAt(subtitles, outTime)) : null;
  const totalDuration =
    typeof durationSec === "number" && durationSec > 0
      ? durationSec
      : segments.reduce((sum, s) => sum + Math.max(0, s.localEnd - s.localStart), 0);

  // Follow the player closely while playing, so subtitles and layout switches line up with speech.
  useEffect(() => {
    if (!isPlaying || typeof window === "undefined" || typeof window.requestAnimationFrame !== "function") {
      return undefined;
    }
    let raf = 0;
    const tick = () => {
      const video = videoRef.current;
      if (video) {
        setOutTime(outputTimeAt(segments, segmentIndex, video.currentTime));
        boundaryRef.current(); // Minor: stop or switch piece on time, not up to ~250 ms late on the next timeupdate
        const canvas = blurCanvasRef.current;
        if (canvas && ctxCanvasRef.current !== canvas) {
          ctxCanvasRef.current = canvas; // ask for the context once per canvas (jsdom has none)
          try {
            ctxRef.current = canvas.getContext("2d");
          } catch {
            ctxRef.current = null;
          }
        }
        const ctx = canvas && !isCrop ? ctxRef.current : null;
        if (canvas && ctx && video.readyState >= 2) {
          try {
            ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
          } catch {
            // a frame that cannot be drawn yet: keep the previous background
          }
        }
      }
      raf = window.requestAnimationFrame(tick);
    };
    raf = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(raf);
  }, [isPlaying, segments, segmentIndex, isCrop]);

  useEffect(() => {
    onTimeChange?.(outTime, isPlaying);
  }, [outTime, isPlaying, onTimeChange]);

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
    setSegmentIndex(0);
    setIsEnded(false);
    setLooping(false);
    setOutTime(0);
    setMediaError(null);
    pendingSeekTimeRef.current = null;
    shouldAutoPlayRef.current = true;
    setIsPlaying(true);
  }, [clipId]);

  const applyPrefsToVideo = (video: HTMLVideoElement | null, nextPrefs: PlayerPrefs) => {
    if (!video) return;
    try {
      video.volume = nextPrefs.volume;
      video.muted = nextPrefs.muted;
      video.playbackRate = nextPrefs.rate;
    } catch {
      // Ignore media property errors in jsdom
    }
  };

  useEffect(() => {
    applyPrefsToVideo(videoRef.current, prefs);
  }, [prefs]);

  const updatePrefs = (nextPrefs: PlayerPrefs) => {
    setPrefs(nextPrefs);
    writePlayerPrefs(nextPrefs);
  };

  const seekAndPlay = (targetIndex: number, autoPlay: boolean, targetLocalTime?: number) => {
    const seg = segments[targetIndex];
    const video = videoRef.current;
    if (!seg || !video) return;
    const localTime = targetLocalTime ?? seg.localStart;
    shouldAutoPlayRef.current = autoPlay;
    setIsEnded(false);
    setMediaError(null);
    if (video.getAttribute("src") === seg.src) {
      pendingSeekTimeRef.current = null;
      try {
        video.currentTime = localTime;
      } catch {
        // Ignore seek errors on unbuffered fake elements in tests
      }
      if (autoPlay) {
        setIsPlaying(true);
        void video.play?.()?.catch(() => {});
      }
    } else {
      pendingSeekTimeRef.current = localTime;
    }
  };

  // End of the current piece: go to the next piece, loop back to start, or stop.
  const checkBoundary = () => {
    const video = videoRef.current;
    if (!video || !activeSegment || video.currentTime < activeSegment.localEnd - 0.05) return;
    if (segmentIndex < segments.length - 1) {
      const nextIdx = segmentIndex + 1;
      if (segments[nextIdx].src !== activeSegment.src) {
        video.pause();
      }
      setSegmentIndex(nextIdx);
      seekAndPlay(nextIdx, true);
    } else if (looping && segments.length > 0) {
      const first = segments[0];
      if (first.src !== activeSegment.src) {
        video.pause();
      }
      setOutTime(0);
      setSegmentIndex(0);
      seekAndPlay(0, true, first.localStart);
    } else if (!video.paused || isPlaying) {
      video.pause();
      shouldAutoPlayRef.current = false;
      setIsPlaying(false);
      setIsEnded(true);
    }
  };
  const boundaryRef = useRef(checkBoundary);
  boundaryRef.current = checkBoundary;

  const handleSeekBy = (deltaSec: number) => {
    if (segments.length === 0) return;
    const video = videoRef.current;
    const currentOut = video ? outputTimeAt(segments, segmentIndex, video.currentTime) : outTime;
    const targetOut = currentOut + deltaSec;
    if (targetOut >= totalDuration && totalDuration > 0) {
      if (looping) {
        const first = segments[0];
        if (video && first.src !== activeSegment?.src) {
          video.pause();
        }
        setOutTime(0);
        setIsEnded(false);
        setSegmentIndex(0);
        seekAndPlay(0, isPlaying, first.localStart);
      } else {
        const lastIdx = segments.length - 1;
        const last = segments[lastIdx];
        if (video && last.src !== activeSegment?.src) {
          video.pause();
        }
        setOutTime(totalDuration);
        setSegmentIndex(lastIdx);
        seekAndPlay(lastIdx, false, last.localEnd);
        video?.pause();
        shouldAutoPlayRef.current = false;
        setIsPlaying(false);
        setIsEnded(true);
      }
      return;
    }

    const clampedOut = Math.max(0, targetOut);
    const { index, localTime } = locateOutputTime(segments, clampedOut);
    const targetSeg = segments[index];
    if (!targetSeg) return;
    setIsEnded(false);
    setOutTime(clampedOut);
    if (index !== segmentIndex) {
      if (video && targetSeg.src !== activeSegment?.src) {
        video.pause();
      }
      setSegmentIndex(index);
    }
    seekAndPlay(index, isPlaying, localTime);
  };

  const handleReplay = () => {
    setIsEnded(false);
    setSegmentIndex(0);
    shouldAutoPlayRef.current = true;
    setIsPlaying(true);
    const video = videoRef.current;
    const first = segments[0];
    if (video && first) {
      try {
        video.currentTime = first.localStart;
      } catch {
        // Ignore seek errors on unbuffered elements
      }
      void video.play?.()?.catch(() => {});
    }
  };

  const handleTogglePlayPause = () => {
    if (isEnded) {
      handleReplay();
      return;
    }
    const video = videoRef.current;
    if (!video) return;
    if (isPlaying) {
      shouldAutoPlayRef.current = false;
      video.pause();
      setIsPlaying(false);
    } else {
      shouldAutoPlayRef.current = true;
      setIsPlaying(true);
      void video.play?.()?.catch(() => {});
    }
  };

  const handlePlayFrom = (atSec: number, play = true) => {
    const clampedOut = Math.max(0, Math.min(totalDuration, atSec));
    const { index, localTime } = locateOutputTime(segments, clampedOut);
    const targetSeg = segments[index];
    if (!targetSeg) return;
    setIsEnded(false);
    setOutTime(clampedOut);
    if (index !== segmentIndex) {
      if (videoRef.current && targetSeg.src !== activeSegment?.src) {
        videoRef.current.pause();
      }
      setSegmentIndex(index);
    }
    const nextPlay = play ? true : isPlaying;
    shouldAutoPlayRef.current = nextPlay;
    if (play) setIsPlaying(true);
    seekAndPlay(index, nextPlay, localTime);
  };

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
      handlePlayFrom(playerCommand.atSec ?? 0, true);
    } else if (playerCommand.kind === "seek") {
      handlePlayFrom(playerCommand.atSec ?? 0, false);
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
          className={`clip-source-video-wrap${isCrop ? " is-crop" : " is-fit"}`}
          data-layout={layoutName}
        >
          {!isCrop ? (
            <canvas
              ref={blurCanvasRef}
              className={`clip-source-backdrop${layoutName === "fit_solid" ? " is-solid" : ""}`}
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
                : { objectFit: "contain" }
            }
            src={activeSegment.src}
            preload="metadata"
            playsInline
            onLoadedMetadata={() => {
              const video = videoRef.current;
              if (!video) return;
              if (video.videoWidth > 0 && video.videoHeight > 0) {
                setVideoAspect(video.videoWidth / video.videoHeight);
              }
              applyPrefsToVideo(video, prefs);
              const targetTime = pendingSeekTimeRef.current ?? activeSegment.localStart;
              pendingSeekTimeRef.current = null;
              try {
                video.currentTime = targetTime;
              } catch {
                // Ignore seek before metadata ready
              }
              setOutTime(outputTimeAt(segments, segmentIndex, targetTime));
              if (shouldAutoPlayRef.current) {
                setIsPlaying(true);
                void video.play?.()?.catch(() => {});
              }
            }}
            onTimeUpdate={() => {
              const video = videoRef.current;
              if (!video) return;
              setOutTime(outputTimeAt(segments, segmentIndex, video.currentTime));
              checkBoundary();
            }}
            onError={() => {
              setMediaError("Video proxy sumber belum tersedia untuk project ini.");
              setIsPlaying(false);
            }}
          />

          {hookVisibleAt(resolvedHookStyle, outTime) && hookText.trim() ? (
            <div
              className="clip-hook-overlay"
              aria-hidden="true"
              style={{
                ...(effPreview
                  ? anchorPositionStyle(effPreview.hook.anchor, effPreview.hook.offsetPct)
                  : { top: `${resolvedHookStyle.topPct}%` }),
                ...(effPreview ? { fontSize: `${effPreview.hook.fontPct}cqh`, fontFamily: effPreview.fontFamily } : {}),
                ...(effPreview?.hook.box.enabled ? boxOverlayStyle(effPreview.hook.box) : {}),
                color: resolvedHookStyle.color,
                textShadow: buildHookTextShadow(resolvedHookStyle.outlineColor, resolvedHookStyle.outlineWidthPx),
              }}
            >
              {hookText}
            </div>
          ) : null}

          {subtitleText && resolvedSubStyle ? (
            <div
              className="clip-subtitle-overlay"
              data-testid="clip-subtitle-overlay"
              style={{
                ...(effPreview
                  ? anchorPositionStyle(effPreview.subtitle.anchor, effPreview.subtitle.offsetPct)
                  : { bottom: `${resolvedSubStyle.bottomPct}%` }),
                ...(effPreview ? { fontFamily: effPreview.fontFamily } : {}),
                ...(effPreview?.subtitle.box.enabled ? boxOverlayStyle(effPreview.subtitle.box) : {}),
                color: resolvedSubStyle.color,
                fontSize: `${resolvedSubStyle.fontPct}cqh`,
                textTransform: resolvedSubStyle.uppercase ? "uppercase" : undefined,
                textShadow: buildHookTextShadow(resolvedSubStyle.outlineColor, resolvedSubStyle.outlineWidthPx),
              }}
            >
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
            </div>
          ) : null}
        </div>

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
