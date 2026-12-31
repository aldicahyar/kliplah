import { useMemo } from "react";
import { musicBoost, quietPartsUnder, type QuietPart } from "../audio/autoLevel";
import { musicEnd, soundKeyOf, type ClipAudio } from "../audio/clipAudio";
import type { SoundCatalog } from "../audio/soundCatalog";
import type { EditorAudioState } from "../audio/useEditorAudio";
import { loopMarks, musicWave, wavePath } from "../audio/waveform";
import type { AudioTimelineBlock } from "./audioTrack";

export interface AudioTrackDecorationsProps {
  audio: ClipAudio;
  blocks: ReadonlyArray<AudioTimelineBlock>;
  clipDuration: number;
  leadPx: number;
  pxPerSec: number;
  sounds?: SoundCatalog;
  editorAudio?: EditorAudioState;
  quiet?: readonly QuietPart[];
}

const NO_QUIET: readonly QuietPart[] = [];
const WAVE_HEIGHT_PX = 20;
const MIN_WAVE_POINTS = 16;
const MAX_WAVE_POINTS = 240;

/**
 * Renders music waveform SVG, yellow loop markers, and status labels over the music block.
 * Elements deliberately omit `data-kind` so keyboard ArrowLeft/Right across blocks ignores them.
 */
export function AudioTrackDecorations({
  audio,
  blocks,
  clipDuration,
  leadPx,
  pxPerSec,
  sounds,
  editorAudio,
  quiet = NO_QUIET,
}: AudioTrackDecorationsProps) {
  const musicBlock = blocks.find((b) => b.kind === "music") ?? null;
  const music = audio.music;
  const musicKey = music ? soundKeyOf("music", music.asset_id) : null;
  const songDur = musicKey ? (sounds?.find(musicKey)?.duration ?? 0) : 0;
  const peaks = musicKey ? (editorAudio?.peaksOf(musicKey) ?? null) : null;
  const state = musicKey ? (editorAudio?.stateOf(musicKey) ?? null) : null;

  const end = music ? musicEnd(music, clipDuration) : 0;
  const widthPx = music ? Math.max(12, (end - music.start) * pxPerSec) : 0;
  const points = Math.max(MIN_WAVE_POINTS, Math.min(MAX_WAVE_POINTS, Math.round(widthPx / 3)));

  const path = useMemo(() => {
    if (!music || !peaks || peaks.length === 0 || songDur <= 0 || widthPx <= 0) return "";
    const sampled = musicWave(peaks, music, clipDuration, songDur, points);
    return wavePath(sampled, widthPx, WAVE_HEIGHT_PX);
  }, [music, peaks, songDur, widthPx, clipDuration, points]);

  const marks = useMemo(() => {
    if (!music || songDur <= 0) return [];
    return loopMarks(music, clipDuration, songDur);
  }, [music, clipDuration, songDur]);

  if (!music || !musicBlock) return null;

  const bands = musicBoost(audio) > 1 ? quietPartsUnder(music, quiet, clipDuration) : [];

  const leftPx = leadPx + music.start * pxPerSec;
  const topPx = musicBlock.row * 24 + 2;

  return (
    <div
      className="editor-audio-decor"
      aria-hidden="true"
      style={{
        position: "absolute",
        left: `${leftPx}px`,
        top: `${topPx}px`,
        width: `${widthPx}px`,
        height: `${WAVE_HEIGHT_PX}px`,
        pointerEvents: "none",
      }}
    >
      {bands.map((band) => (
        <span
          key={`quiet-${band.start}`}
          className="editor-audio-quiet"
          style={{ left: `${(band.start - music.start) * pxPerSec}px`, width: `${(band.end - band.start) * pxPerSec}px` }}
        />
      ))}
      {path && state === "ready" ? (
        <svg
          className="editor-audio-wave-svg"
          viewBox={`0 0 ${widthPx} ${WAVE_HEIGHT_PX}`}
          preserveAspectRatio="none"
          aria-hidden="true"
        >
          <path className="editor-audio-wave-path" d={path} />
        </svg>
      ) : null}
      {marks.map((t) => (
        <span
          key={`loop-${t}`}
          className="editor-audio-loop-mark"
          style={{ left: `${(t - music.start) * pxPerSec}px` }}
          aria-hidden="true"
        />
      ))}
    </div>
  );
}
