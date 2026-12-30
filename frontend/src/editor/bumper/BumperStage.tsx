import { useEffect, useRef, useState } from "react";
import type { PlayerPrefs } from "../../lib/playerPrefs";
import { StageNotes, StageSwitch } from "../cover/StageParts";
import type { StageView } from "../cover/useStageView";
import { useReducedMotion } from "../useReducedMotion";
import type { BumperPreviewState } from "./useBumperPreview";

const VIEWS: ReadonlyArray<{ id: StageView; label: string }> = [
  { id: "cover", label: "Bumper" },
  { id: "video", label: "Video" },
];

export interface BumperStageProps {
  state: BumperPreviewState;
  view: StageView;
  onView: (view: StageView) => void;
  prefs: PlayerPrefs;
  /** Another sound is being tried. */
  quiet: boolean;
  /** The bumper started to play. */
  onPlay: () => void;
}

/** Keys that the controls of a video use themselves; the editor has other uses for them. */
const PLAYER_KEYS: ReadonlySet<string> = new Set([" ", "ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End"]);

/** How far the player may be from the middle and still count as resting there. */
const RESTING_S = 0.1;

interface BumperPlayerProps extends Pick<BumperStageProps, "prefs" | "quiet" | "onPlay"> {
  url: string;
  broken: boolean;
  onBroken: () => void;
}

/** One result, played from its start as soon as it is there. */
function BumperPlayer({ url, broken, onBroken, prefs, quiet, onPlay }: BumperPlayerProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const restingRef = useRef(false);
  const quietAtFirstRef = useRef(quiet);
  const reducedMotion = useReducedMotion();
  /** Shows the middle: the first and last frames may be faded to black, which is nothing to look at. */
  const rest = () => {
    const video = videoRef.current;
    if (!video || !Number.isFinite(video.duration)) return;
    restingRef.current = true;
    video.currentTime = video.duration / 2;
  };
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    video.volume = prefs.volume;
    video.muted = prefs.muted;
  }, [prefs.volume, prefs.muted]);
  useEffect(() => {
    const video = videoRef.current;
    if (!video || reducedMotion || quietAtFirstRef.current) return;
    // A browser may refuse to start by itself, or be interrupted by the next result; the play button remains.
    video.play().catch(rest);
  }, [reducedMotion]);
  useEffect(() => {
    const video = videoRef.current;
    return () => video?.pause();
  }, []);
  useEffect(() => {
    if (quiet) videoRef.current?.pause();
  }, [quiet]);
  return (
    <video
      ref={videoRef}
      src={url}
      aria-label="Pratinjau bumper"
      className={broken ? "is-broken" : undefined}
      controls
      playsInline
      onLoadedMetadata={(e) => {
        if (e.currentTarget.paused) rest();
      }}
      onEnded={rest}
      onPlay={(e) => {
        const video = e.currentTarget;
        const inMiddle = Math.abs(video.currentTime - video.duration / 2) < RESTING_S; // not moved by the user
        if (restingRef.current && inMiddle) video.currentTime = 0;
        restingRef.current = false;
        onPlay();
      }}
      onKeyDown={(e) => {
        if (PLAYER_KEYS.has(e.key) && !e.ctrlKey && !e.metaKey) e.stopPropagation();
      }}
      onError={onBroken}
    />
  );
}

/** The video made by the server; the old one stays until the new one has arrived. */
function BumperVideo({ state, prefs, quiet, onPlay }: Pick<BumperStageProps, "state" | "prefs" | "quiet" | "onPlay">) {
  const url = state.preview?.url ?? null;
  const [brokenUrl, setBrokenUrl] = useState<string | null>(null);
  const [tries, setTries] = useState(0);
  const broken = url !== null && url === brokenUrl;
  const error = state.error ?? (broken && !state.loading ? "Video bumper gagal dimuat." : null);
  const retry = () => {
    setBrokenUrl(null);
    setTries((n) => n + 1); // a new element, because the address of the video may be the same
    state.retry();
  };
  return (
    <div className="cover-stage-picture" aria-busy={state.loading}>
      {url !== null ? (
        <BumperPlayer
          key={`${tries} ${url}`}
          url={url}
          broken={broken}
          onBroken={() => setBrokenUrl(url)}
          prefs={prefs}
          quiet={quiet}
          onPlay={onPlay}
        />
      ) : null}
      <StageNotes busyText={state.loading ? "Menyusun bumper..." : null} error={error} onRetry={retry} />
    </div>
  );
}

/** Lies over the video, which keeps its place and its moment underneath. */
export function BumperStage({ state, view, onView, prefs, quiet, onPlay }: BumperStageProps) {
  return (
    <>
      <StageSwitch views={VIEWS} view={view} onView={onView} />
      {view === "cover" ? (
        <div className="cover-stage bumper-stage">
          <BumperVideo state={state} prefs={prefs} quiet={quiet} onPlay={onPlay} />
        </div>
      ) : null}
    </>
  );
}
