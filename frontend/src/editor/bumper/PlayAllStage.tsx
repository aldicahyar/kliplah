import { useEffect, useRef, useState } from "react";
import type { PlayerPrefs } from "../../lib/playerPrefs";
import type { BumperPosition } from "./bumperDoc";

export interface PlayAllStageProps {
  /** The bumper that covers the clip; null while the clip itself is on. */
  showing: BumperPosition | null;
  introUrl: string | null;
  outroUrl: string | null;
  prefs: PlayerPrefs;
  /** The bumper that is showing has played to its end. */
  onEnded: () => void;
  onFailed: (reason: string) => void;
}

const LABELS: Record<BumperPosition, string> = { intro: "Intro", outro: "Outro" };
const BROKEN = "Video bumper gagal dimuat.";
const REFUSED = "Browser menolak memutar bumper. Tekan Putar semua sekali lagi.";

interface BumperTurnProps extends Pick<PlayAllStageProps, "prefs" | "onEnded" | "onFailed"> {
  position: BumperPosition;
  url: string;
  active: boolean;
}

/** One bumper, loaded from the start and played when it is its turn. */
function BumperTurn({ position, url, active, prefs, onEnded, onFailed }: BumperTurnProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [broken, setBroken] = useState(false);
  const onFailedRef = useRef(onFailed);
  onFailedRef.current = onFailed;

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    video.volume = prefs.volume;
    video.muted = prefs.muted;
  }, [prefs.volume, prefs.muted]);
  useEffect(() => {
    const video = videoRef.current;
    if (!active || !video) return undefined;
    if (broken) {
      onFailedRef.current(BROKEN);
      return undefined;
    }
    video.play().catch((error: unknown) => {
      // Only a refusal: a pause also ends in an error, and a broken file is told by the video itself.
      if (error instanceof DOMException && error.name === "NotAllowedError") onFailedRef.current(REFUSED);
    });
    return () => video.pause();
  }, [active, broken]);

  return (
    <video
      ref={videoRef}
      src={url}
      aria-label={LABELS[position]}
      hidden={!active}
      preload="auto"
      playsInline
      onEnded={onEnded}
      onError={() => setBroken(true)}
    />
  );
}

/** Lies over the clip during the bumpers. It stays there unseen during the clip, so that the outro starts at once. */
export function PlayAllStage({ showing, introUrl, outroUrl, ...turn }: PlayAllStageProps) {
  return (
    <div className="cover-stage bumper-stage play-all-stage" hidden={showing === null}>
      {introUrl !== null ? (
        <BumperTurn position="intro" url={introUrl} active={showing === "intro"} {...turn} />
      ) : null}
      {outroUrl !== null ? (
        <BumperTurn position="outro" url={outroUrl} active={showing === "outro"} {...turn} />
      ) : null}
    </div>
  );
}
