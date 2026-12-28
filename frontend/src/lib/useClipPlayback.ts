import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { useProjectDetail } from "../api/projects";
import {
  locateOutputTime,
  normalizeClipPieces,
  outputTimeAt,
  resolvePiecePlaybackSegments,
  type PlaybackSegment,
} from "./clipPreview";
import { renderSourceSize, type SourceSize } from "./framing";
import { readPlayerPrefs, writePlayerPrefs, type PlayerPrefs } from "./playerPrefs";

export interface UseClipPlaybackOptions {
  clipId?: string;
  projectId: string;
  pieces: unknown;
  projectRanges: number[][] | null | undefined;
  durationSec?: number;
  autoPlay?: boolean;
  isCrop?: boolean;
  voiceLevel?: number;
  lockRate?: boolean;
  keepMomentOnTrim?: boolean;
  onTimeChange?: (outTime: number, isPlaying: boolean) => void;
}

export interface UseClipPlaybackResult {
  videoRef: RefObject<HTMLVideoElement | null>;
  blurCanvasRef: RefObject<HTMLCanvasElement | null>;
  segments: PlaybackSegment[];
  activeSegment: PlaybackSegment | null;
  segmentIndex: number;
  outTime: number;
  duration: number;
  playing: boolean;
  isEnded: boolean;
  looping: boolean;
  setLooping: React.Dispatch<React.SetStateAction<boolean>>;
  /** Original source size of the piece on screen (what the renderer crops from), not the proxy size. */
  sourceSize: SourceSize | null;
  mediaError: string | null;
  prefs: PlayerPrefs;
  updatePrefs: (next: PlayerPrefs) => void;
  play: () => void;
  pause: () => void;
  toggle: () => void;
  seek: (atSec: number, autoPlay?: boolean) => void;
  seekBy: (deltaSec: number) => void;
  stepFrame: (dir: 1 | -1) => void;
  replay: () => void;
  videoProps: {
    src: string | undefined;
    onLoadedMetadata: () => void;
    onTimeUpdate: () => void;
    onError: () => void;
  };
}

const FRAME_SEC = 1 / 30;
const MOMENT_EPS_S = 0.001;

export function drawBlurBackdrop(
  canvas: HTMLCanvasElement | null,
  video: HTMLVideoElement | null,
): void {
  if (!canvas || !video || video.readyState < 2) return;
  try {
    const ctx = canvas.getContext("2d");
    if (ctx) ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
  } catch {
    // keep previous background
  }
}

export function useClipPlayback({
  clipId,
  projectId,
  pieces,
  projectRanges,
  durationSec,
  autoPlay = false,
  isCrop = false,
  voiceLevel = 1,
  lockRate = false,
  keepMomentOnTrim = false,
  onTimeChange,
}: UseClipPlaybackOptions): UseClipPlaybackResult {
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
  const [videoEntry, setVideoEntry] = useState<{ key: string; size: SourceSize } | null>(null);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const blurCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const ctxCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const ctxRef = useRef<CanvasRenderingContext2D | null>(null);
  const shouldAutoPlayRef = useRef(autoPlay);
  const pendingSeekTimeRef = useRef<number | null>(null);

  const activeSegment = segments[segmentIndex] ?? segments[0] ?? null;
  const sourceKey = `${clipId ?? ""}|${activeSegment?.src ?? ""}`;
  const videoSize = videoEntry?.key === sourceKey ? videoEntry.size : null;
  const activeProjectId = activeSegment ? normalizedPieces[activeSegment.index]?.projectId : undefined;
  const activeProject = useProjectDetail(activeProjectId).data?.project;
  const recordedWidth = activeProject?.source_width ?? 0;
  const recordedHeight = activeProject?.source_height ?? 0;
  const sourceSize = useMemo(() => {
    if (!videoSize) return null;
    const recorded =
      recordedWidth > 0 && recordedHeight > 0 ? { width: recordedWidth, height: recordedHeight } : null;
    return renderSourceSize(videoSize, recorded);
  }, [videoSize, recordedWidth, recordedHeight]);
  const totalDuration =
    typeof durationSec === "number" && durationSec > 0
      ? durationSec
      : segments.reduce((sum, s) => sum + Math.max(0, s.localEnd - s.localStart), 0);

  const applyPrefsToVideo = useCallback(
    (video: HTMLVideoElement | null, nextPrefs: PlayerPrefs) => {
      if (!video) return;
      try {
        const scaled = nextPrefs.volume * Math.max(0, Math.min(1, voiceLevel));
        video.volume = Math.max(0, Math.min(1, scaled));
        video.muted = nextPrefs.muted;
        video.playbackRate = lockRate ? 1 : nextPrefs.rate;
      } catch {
        // Ignore media property errors in jsdom
      }
    },
    [voiceLevel, lockRate],
  );

  useEffect(() => {
    applyPrefsToVideo(videoRef.current, prefs);
  }, [prefs, applyPrefsToVideo]);

  const segmentsKey = useMemo(
    () => segments.map((s) => `${s.src}:${s.localStart}-${s.localEnd}`).join("|"),
    [segments],
  );
  const prevMomentRef = useRef({ clipId, segmentsKey, segments });

  useEffect(() => {
    const prev = prevMomentRef.current;
    prevMomentRef.current = { clipId, segmentsKey, segments };
    if (!keepMomentOnTrim || prev.clipId !== clipId || !prev.segmentsKey || prev.segmentsKey === segmentsKey) {
      return;
    }
    const video = videoRef.current;
    if (!video || segments.length === 0) return;
    // Local times of different source videos overlap, so only pieces of the video being played can match.
    const playedSrc = prev.segments[segmentIndex]?.src;
    const curLocal = pendingSeekTimeRef.current ?? video.currentTime;
    const holdsMoment = (s: PlaybackSegment | undefined) =>
      s !== undefined &&
      s.src === playedSrc &&
      curLocal >= s.localStart - MOMENT_EPS_S &&
      curLocal <= s.localEnd + MOMENT_EPS_S;
    const idx = holdsMoment(segments[segmentIndex]) ? segmentIndex : segments.findIndex(holdsMoment);
    if (idx !== -1) {
      setSegmentIndex(idx);
      setOutTime(outputTimeAt(segments, idx, curLocal));
      return;
    }
    const first = segments[0];
    pendingSeekTimeRef.current = null;
    setSegmentIndex(0);
    setOutTime(0);
    try {
      video.currentTime = first.localStart;
    } catch {
      // Ignore seek errors on fake media elements
    }
  }, [clipId, keepMomentOnTrim, segmentIndex, segments, segmentsKey]);

  const updatePrefs = useCallback((nextPrefs: PlayerPrefs) => {
    setPrefs(nextPrefs);
    writePlayerPrefs(nextPrefs);
  }, []);

  useEffect(() => {
    setSegmentIndex(0);
    setIsEnded(false);
    setLooping(false);
    setOutTime(0);
    setMediaError(null);
    pendingSeekTimeRef.current = null;
    shouldAutoPlayRef.current = autoPlay;
    setIsPlaying(autoPlay);
  }, [clipId, autoPlay]);

  const seekAndPlay = useCallback(
    (targetIndex: number, playAfter: boolean, targetLocalTime?: number) => {
      const seg = segments[targetIndex];
      const video = videoRef.current;
      if (!seg || !video) return;
      const localTime = targetLocalTime ?? seg.localStart;
      shouldAutoPlayRef.current = playAfter;
      setIsEnded(false);
      setMediaError(null);
      if (video.getAttribute("src") === seg.src) {
        pendingSeekTimeRef.current = null;
        try {
          video.currentTime = localTime;
        } catch {
          // Ignore seek errors on unbuffered fake elements in tests
        }
        if (playAfter) {
          setIsPlaying(true);
          void video.play?.()?.catch(() => {});
        }
      } else {
        pendingSeekTimeRef.current = localTime;
      }
    },
    [segments],
  );

  const checkBoundary = useCallback(() => {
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
  }, [activeSegment, isPlaying, looping, seekAndPlay, segmentIndex, segments]);

  const boundaryRef = useRef(checkBoundary);
  boundaryRef.current = checkBoundary;

  useEffect(() => {
    if (
      !isPlaying ||
      typeof window === "undefined" ||
      typeof window.requestAnimationFrame !== "function"
    ) {
      return undefined;
    }
    let raf = 0;
    const tick = () => {
      const video = videoRef.current;
      if (video) {
        setOutTime(outputTimeAt(segments, segmentIndex, video.currentTime));
        boundaryRef.current();
        const canvas = blurCanvasRef.current;
        if (canvas && ctxCanvasRef.current !== canvas) {
          ctxCanvasRef.current = canvas;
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
            // keep previous background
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

  const seekBy = useCallback(
    (deltaSec: number) => {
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
    },
    [activeSegment?.src, isPlaying, looping, outTime, seekAndPlay, segmentIndex, segments, totalDuration],
  );

  const replay = useCallback(() => {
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
        // Ignore seek errors
      }
      void video.play?.()?.catch(() => {});
    }
  }, [segments]);

  const play = useCallback(() => {
    if (isEnded) {
      replay();
      return;
    }
    const video = videoRef.current;
    if (!video) return;
    shouldAutoPlayRef.current = true;
    setIsPlaying(true);
    void video.play?.()?.catch(() => {});
  }, [isEnded, replay]);

  const pause = useCallback(() => {
    const video = videoRef.current;
    if (!video) return;
    shouldAutoPlayRef.current = false;
    video.pause();
    setIsPlaying(false);
  }, []);

  const toggle = useCallback(() => {
    if (isEnded) {
      replay();
      return;
    }
    if (isPlaying) {
      pause();
    } else {
      play();
    }
  }, [isEnded, isPlaying, pause, play, replay]);

  const seek = useCallback(
    (atSec: number, playAfter = false) => {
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
      const nextPlay = playAfter ? true : isPlaying;
      shouldAutoPlayRef.current = nextPlay;
      if (playAfter) setIsPlaying(true);
      seekAndPlay(index, nextPlay, localTime);
    },
    [activeSegment?.src, isPlaying, seekAndPlay, segmentIndex, segments, totalDuration],
  );

  const stepFrame = useCallback(
    (dir: 1 | -1) => {
      seekBy(dir * FRAME_SEC);
    },
    [seekBy],
  );

  const onLoadedMetadata = useCallback(() => {
    const video = videoRef.current;
    if (!video || !activeSegment) return;
    if (video.videoWidth > 0 && video.videoHeight > 0) {
      setVideoEntry({
        key: sourceKey,
        size: { width: video.videoWidth, height: video.videoHeight },
      });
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
  }, [activeSegment, applyPrefsToVideo, prefs, segmentIndex, segments, sourceKey]);

  const onTimeUpdate = useCallback(() => {
    const video = videoRef.current;
    if (!video) return;
    setOutTime(outputTimeAt(segments, segmentIndex, video.currentTime));
    checkBoundary();
  }, [checkBoundary, segmentIndex, segments]);

  const onError = useCallback(() => {
    setMediaError("Video proxy sumber belum tersedia untuk project ini.");
    setIsPlaying(false);
  }, []);

  return {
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
    sourceSize,
    mediaError,
    prefs,
    updatePrefs,
    play,
    pause,
    toggle,
    seek,
    seekBy,
    stepFrame,
    replay,
    videoProps: {
      src: activeSegment?.src,
      onLoadedMetadata,
      onTimeUpdate,
      onError,
    },
  };
}
