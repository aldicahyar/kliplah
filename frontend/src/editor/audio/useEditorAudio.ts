import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { outputTimeAt } from "../../lib/clipPreview";
import type { UseClipPlaybackResult } from "../../lib/useClipPlayback";
import { createAudioEngine, type AudioEngine, type SoundState } from "./audioEngine";
import { planSounds, scheduleKey } from "./audioPlan";
import type { QuietPart } from "./autoLevel";
import { soundKeyOf, VOLUME_MAX, type ClipAudio } from "./clipAudio";
import { headroom } from "./mixMath";
import type { SoundCatalog } from "./soundCatalog";
import { peaksOf as extractPeaks } from "./waveform";

const WATCHDOG_MS = 250;
const DRIFT_TOLERANCE_S = 0.08;

export interface UseEditorAudioOptions {
  playback: UseClipPlaybackResult;
  audio: ClipAudio;
  clipDuration: number;
  gainDb: number;
  /** Empty while they are being measured; the music stays level until then. */
  quiet: readonly QuietPart[];
  sounds: SoundCatalog;
}

export interface EditorAudioState {
  stateOf: (soundKey: string) => SoundState | null;
  peaksOf: (soundKey: string) => number[] | null;
  retry: () => void;
}

function isVideoActuallyPlaying(video: HTMLVideoElement | null): boolean {
  if (!video) return false;
  return !video.paused && !video.seeking && !video.ended && video.readyState >= 3;
}

async function fetchAudioArrayBuffer(url: string): Promise<ArrayBuffer> {
  const res = await fetch(url);
  if (!res.ok) {
    const err = new Error(`Gagal memuat audio (HTTP ${res.status}).`) as Error & { status?: number };
    err.status = res.status;
    throw err;
  }
  return res.arrayBuffer();
}

function createBrowserAudioContext(): AudioContext {
  const Ctor =
    window.AudioContext ??
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctor) {
    throw new Error("AudioContext tidak tersedia.");
  }
  return new Ctor();
}

/**
 * Coordinates the Web Audio engine with the `<video>` clock element.
 * Return object identity is strictly memoized on sound states/peaks/catalog status, never on `outTime`.
 */
export function useEditorAudio({
  playback,
  audio,
  clipDuration,
  gainDb,
  quiet,
  sounds,
}: UseEditorAudioOptions): EditorAudioState {
  const [engineStates, setEngineStates] = useState<Record<string, SoundState>>({});
  const [peaksMap, setPeaksMap] = useState<Record<string, number[]>>({});
  const [retryTick, setRetryTick] = useState(0);

  const engineRef = useRef<AudioEngine | null>(null);
  const attachedVideoRef = useRef<HTMLVideoElement | null>(null);
  const detachVideoRef = useRef<(() => void) | null>(null);

  const audioRef = useRef(audio);
  audioRef.current = audio;
  const clipDurationRef = useRef(clipDuration);
  clipDurationRef.current = clipDuration;
  const playbackRef = useRef(playback);
  playbackRef.current = playback;
  const gainDbRef = useRef(gainDb);
  gainDbRef.current = gainDb;
  const quietRef = useRef(quiet);
  quietRef.current = quiet;

  const getVideoOutTime = useCallback((video: HTMLVideoElement): number => {
    const pb = playbackRef.current;
    return outputTimeAt(pb.segments, pb.segmentIndex, video.currentTime);
  }, []);

  const durationOf = useCallback((soundKey: string): number | null => {
    const buf = engineRef.current?.bufferOf(soundKey);
    return buf ? buf.duration : null;
  }, []);

  const computeLevels = useCallback(() => {
    const pb = playbackRef.current;
    const a = audioRef.current;
    const master = pb.prefs.muted ? 0 : pb.prefs.volume * headroom(gainDbRef.current);
    const items: Record<string, number> = {};
    for (const s of a.sfx) {
      items[s.id] = s.volume / VOLUME_MAX;
    }
    return {
      master,
      music: a.music_volume / VOLUME_MAX,
      sfx: a.sfx_volume / VOLUME_MAX,
      items,
    };
  }, []);

  const startFromVideo = useCallback(
    (opts?: { fromPlayingEvent?: boolean; rebuild?: boolean }) => {
      const engine = engineRef.current;
      const video = playbackRef.current.videoRef.current;
      if (!engine || !isVideoActuallyPlaying(video) || !video) return;
      const fromT = getVideoOutTime(video);
      const plan = planSounds(audioRef.current, clipDurationRef.current, fromT, durationOf, quietRef.current);
      engine.setLevels(computeLevels());
      void engine.start(plan, fromT, opts);
    },
    [computeLevels, durationOf, getVideoOutTime],
  );

  // Create/dispose engine (StrictMode-safe).
  useEffect(() => {
    const engine = createAudioEngine({
      createContext: createBrowserAudioContext,
      fetchData: fetchAudioArrayBuffer,
      onState: (key, state) => {
        setEngineStates((prev) => (prev[key] === state ? prev : { ...prev, [key]: state }));
        if (state === "ready") {
          const buf = engine.bufferOf(key);
          if (buf) {
            const channels: Float32Array[] = [];
            for (let ch = 0; ch < buf.numberOfChannels; ch += 1) {
              channels.push(buf.getChannelData(ch));
            }
            const peaks = extractPeaks(channels, buf.sampleRate);
            setPeaksMap((prev) => (prev[key] ? prev : { ...prev, [key]: peaks }));
          }
          if (isVideoActuallyPlaying(playbackRef.current.videoRef.current)) {
            startFromVideo({ rebuild: true });
          }
        }
      },
    });
    engineRef.current = engine;

    const unlock = () => engine.resumeIfCreated();
    window.addEventListener("pointerdown", unlock, { passive: true });
    window.addEventListener("keydown", unlock, { passive: true });

    const watchdog = window.setInterval(() => {
      const video = playbackRef.current.videoRef.current;
      if (!isVideoActuallyPlaying(video) || !video) {
        if (engine.expectedTime() !== null) {
          engine.stop();
        }
        return;
      }
      const videoTime = getVideoOutTime(video);
      const expected = engine.expectedTime();
      if (expected === null) {
        const plan = planSounds(audioRef.current, clipDurationRef.current, videoTime, durationOf, quietRef.current);
        if (plan.length > 0) {
          engine.setLevels(computeLevels());
          void engine.start(plan, videoTime);
        }
      } else if (Math.abs(expected - videoTime) > DRIFT_TOLERANCE_S) {
        startFromVideo();
      }
    }, WATCHDOG_MS);

    return () => {
      window.clearInterval(watchdog);
      window.removeEventListener("pointerdown", unlock);
      window.removeEventListener("keydown", unlock);
      detachVideoRef.current?.();
      detachVideoRef.current = null;
      attachedVideoRef.current = null;
      engine.dispose();
      engineRef.current = null;
    };
  }, [computeLevels, durationOf, getVideoOutTime, startFromVideo]);

  // Attach/reattach listeners whenever the underlying `<video>` DOM node appears or changes.
  // Intentionally runs after every commit because `videoRef` is a stable ref whose `.current`
  // switches from `null` to `<video>` once the clip finishes loading (AGENTS 4.4).
  useEffect(() => {
    const nextVideo = playback.videoRef.current;
    if (nextVideo === attachedVideoRef.current) return;
    detachVideoRef.current?.();
    detachVideoRef.current = null;
    attachedVideoRef.current = nextVideo;
    if (!nextVideo) return;

    const onPlaying = () => startFromVideo({ fromPlayingEvent: true });
    const onStop = () => engineRef.current?.stop();
    const onStalled = () => {
      if (nextVideo.readyState < 3) engineRef.current?.stop();
    };

    nextVideo.addEventListener("playing", onPlaying);
    nextVideo.addEventListener("pause", onStop);
    nextVideo.addEventListener("seeking", onStop);
    nextVideo.addEventListener("waiting", onStop);
    nextVideo.addEventListener("emptied", onStop);
    nextVideo.addEventListener("error", onStop);
    nextVideo.addEventListener("ended", onStop);
    nextVideo.addEventListener("stalled", onStalled);

    detachVideoRef.current = () => {
      nextVideo.removeEventListener("playing", onPlaying);
      nextVideo.removeEventListener("pause", onStop);
      nextVideo.removeEventListener("seeking", onStop);
      nextVideo.removeEventListener("waiting", onStop);
      nextVideo.removeEventListener("emptied", onStop);
      nextVideo.removeEventListener("error", onStop);
      nextVideo.removeEventListener("ended", onStop);
      nextVideo.removeEventListener("stalled", onStalled);
    };

    if (isVideoActuallyPlaying(nextVideo)) {
      startFromVideo({ fromPlayingEvent: true });
    }
  });

  // Load only sounds currently used by the clip once the catalog is ready.
  const usedSoundKeys = useMemo(() => {
    const keys = new Set<string>();
    if (audio.music) keys.add(soundKeyOf("music", audio.music.asset_id));
    for (const s of audio.sfx) keys.add(soundKeyOf(s.source, s.sound_id));
    return Array.from(keys).sort();
  }, [audio.music, audio.sfx]);

  const usedSignature = usedSoundKeys.join("|");

  useEffect(() => {
    const engine = engineRef.current;
    if (!engine || sounds.status !== "ready") return;
    const toLoad: { key: string; url: string }[] = [];
    for (const key of usedSoundKeys) {
      const info = sounds.find(key);
      if (info) toLoad.push({ key, url: info.url });
    }
    engine.load(toLoad);
  }, [sounds, usedSignature, usedSoundKeys, retryTick]);

  // Update levels without rescheduling when volumes/prefs/gainDb change.
  const itemVolSig = useMemo(
    () => audio.sfx.map((s) => `${s.id}:${s.volume}`).join(","),
    [audio.sfx],
  );
  useEffect(() => {
    engineRef.current?.setLevels(computeLevels());
  }, [
    computeLevels,
    playback.prefs.volume,
    playback.prefs.muted,
    gainDb,
    audio.music_volume,
    audio.sfx_volume,
    itemVolSig,
  ]);

  // Rebuild schedule when structural audio or clip duration changes while playing.
  const schedKey = useMemo(() => scheduleKey(audio, quiet), [audio, quiet]);
  const prevSchedRef = useRef(`${schedKey}#${clipDuration}`);
  useEffect(() => {
    const nextKey = `${schedKey}#${clipDuration}`;
    if (prevSchedRef.current === nextKey) return;
    prevSchedRef.current = nextKey;
    if (isVideoActuallyPlaying(playbackRef.current.videoRef.current)) {
      startFromVideo({ rebuild: true });
    }
  }, [schedKey, clipDuration, startFromVideo]);

  const retryCatalog = sounds.retry;
  const retry = useCallback(() => {
    engineRef.current?.clearErrors();
    setEngineStates((prev) => {
      const next: Record<string, SoundState> = {};
      for (const [k, v] of Object.entries(prev)) {
        if (v !== "error" && v !== "missing") next[k] = v;
      }
      return next;
    });
    setRetryTick((n) => n + 1);
    retryCatalog();
  }, [retryCatalog]);

  const catalogStatus = sounds.status;
  const catalogFind = sounds.find;

  const stateOf = useCallback(
    (soundKey: string): SoundState | null => {
      if (catalogStatus === "loading") return "loading";
      if (catalogStatus === "error") return "error";
      const info = catalogFind(soundKey);
      if (!info) return "missing";
      const st = engineStates[soundKey];
      if (st === "missing" || st === "error" || st === "ready") return st;
      return "loading";
    },
    [catalogStatus, catalogFind, engineStates],
  );

  const peaksOf = useCallback(
    (soundKey: string): number[] | null => peaksMap[soundKey] ?? null,
    [peaksMap],
  );

  return useMemo<EditorAudioState>(
    () => ({ stateOf, peaksOf, retry }),
    [stateOf, peaksOf, retry],
  );
}
