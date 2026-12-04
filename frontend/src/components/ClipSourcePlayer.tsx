import { useEffect, useMemo, useRef, useState } from "react";
import { useProjectTranscript } from "../api/projects";
import {
  buildHookTextShadow,
  extractClipSentences,
  normalizeClipPieces,
  resolvePiecePlaybackSegments,
  type HookOverlayStyle,
} from "../lib/clipPreview";

export interface ClipSourcePlayerProps {
  clipId: string;
  projectId: string;
  pieces: unknown;
  projectRanges: number[][] | null | undefined;
  hookText: string;
  hookStyle: HookOverlayStyle;
  playToggleSeq: number;
  onClose: () => void;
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
  playToggleSeq,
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
  const [isPlaying, setIsPlaying] = useState(true);
  const [isEnded, setIsEnded] = useState(false);
  const [mediaError, setMediaError] = useState<string | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const playButtonRef = useRef<HTMLButtonElement | null>(null);
  const shouldAutoPlayRef = useRef(true);
  const prevToggleSeqRef = useRef(playToggleSeq);

  useEffect(() => {
    playButtonRef.current?.focus({ preventScroll: true });
  }, [clipId]);

  const activeSegment = segments[segmentIndex] ?? segments[0] ?? null;

  const transcriptQuery = useProjectTranscript(projectId, true);
  const matchedSentences = useMemo(
    () => extractClipSentences(transcriptQuery.data, normalizedPieces),
    [transcriptQuery.data, normalizedPieces],
  );

  useEffect(() => {
    setSegmentIndex(0);
    setIsEnded(false);
    setMediaError(null);
    shouldAutoPlayRef.current = true;
    setIsPlaying(true);
  }, [clipId]);

  const seekAndPlay = (targetIndex: number, autoPlay: boolean) => {
    const seg = segments[targetIndex];
    const video = videoRef.current;
    if (!seg || !video) return;
    shouldAutoPlayRef.current = autoPlay;
    setIsEnded(false);
    setMediaError(null);
    if (video.getAttribute("src") === seg.src) {
      try {
        video.currentTime = seg.localStart;
      } catch {
        // Ignore seek errors on unbuffered fake elements in tests
      }
      if (autoPlay) {
        setIsPlaying(true);
        void video.play?.()?.catch(() => {});
      }
    }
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

  useEffect(() => {
    if (playToggleSeq !== prevToggleSeqRef.current) {
      prevToggleSeqRef.current = playToggleSeq;
      handleTogglePlayPause();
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
          Cuplikan sumber — bukan hasil akhir 9:16
        </span>
        {segments.length > 1 ? (
          <span className="tabular key-footnote">
            {`Bagian ${segmentIndex + 1}/${segments.length}`}
          </span>
        ) : null}
        <button type="button" className="link-act is-sub" onClick={onClose}>
          Tutup pratinjau
        </button>
      </div>

      <div className="clip-source-stage">
        <div className="clip-source-video-wrap">
          <video
            ref={videoRef}
            className="clip-source-video"
            src={activeSegment.src}
            preload="metadata"
            playsInline
            onLoadedMetadata={() => {
              const video = videoRef.current;
              if (!video) return;
              try {
                video.currentTime = activeSegment.localStart;
              } catch {
                // Ignore seek before metadata ready
              }
              if (shouldAutoPlayRef.current) {
                setIsPlaying(true);
                void video.play?.()?.catch(() => {});
              }
            }}
            onTimeUpdate={() => {
              const video = videoRef.current;
              if (!video) return;
              if (video.currentTime >= activeSegment.localEnd - 0.05) {
                if (segmentIndex < segments.length - 1) {
                  const nextIdx = segmentIndex + 1;
                  setSegmentIndex(nextIdx);
                  seekAndPlay(nextIdx, true);
                } else {
                  video.pause();
                  shouldAutoPlayRef.current = false;
                  setIsPlaying(false);
                  setIsEnded(true);
                }
              }
            }}
            onError={() => {
              setMediaError("Video proxy sumber belum tersedia untuk project ini.");
              setIsPlaying(false);
            }}
          />

          {hookStyle.enabled && hookText.trim() ? (
            <div
              className="clip-hook-overlay"
              aria-hidden="true"
              style={{
                top: `${hookStyle.topPct}%`,
                color: hookStyle.color,
                textShadow: buildHookTextShadow(hookStyle.outlineColor, hookStyle.outlineWidthPx),
              }}
            >
              {hookText}
            </div>
          ) : null}
        </div>

        <div className="clip-source-controls">
          {!isEnded ? (
            <button ref={playButtonRef} type="button" className="btn-outline" onClick={handleTogglePlayPause}>
              {isPlaying ? "Jeda (Spasi)" : "Putar (Spasi)"}
            </button>
          ) : (
            <button type="button" className="btn-outline" onClick={handleReplay}>
              Putar ulang
            </button>
          )}
          <span className="tabular key-footnote">
            {`${formatSecShort(activeSegment.sourceStart)}–${formatSecShort(activeSegment.sourceEnd)}`}
          </span>
          {hookStyle.enabled && hookText.trim() ? (
            <span className="key-footnote">Perkiraan tampilan hook</span>
          ) : null}
        </div>

        {mediaError ? (
          <p className="clip-hook-error" role="alert">
            {mediaError}
          </p>
        ) : null}
      </div>

      <div className="clip-transcript-box" aria-label="Transkrip cuplikan">
        <div className="caps hook-picker-label">Transkrip cuplikan sumber</div>
        {transcriptQuery.isLoading ? (
          <p className="key-footnote">Memuat transkrip...</p>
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
