import { useCallback, useMemo, useState } from "react";
import type { ClipWithStyleOut } from "../../api/clips";
import type { PlayerPrefs } from "../../lib/playerPrefs";
import { lookRevision, type SavedLook } from "../cover/useCoverStage";
import { useStageView } from "../cover/useStageView";
import type { BumperLink } from "../library/bumper/bumperLink";
import type { BumperStageProps } from "./BumperStage";
import type { BumperPosition, Bumpers } from "./bumperDoc";
import { useBumperPreview } from "./useBumperPreview";

type SavedClip = SavedLook &
  Pick<ClipWithStyleOut, "id" | "updated_at" | "source_label_on" | "hook_text" | "subtitles" | "cover">;

export interface BumperStageArgs {
  /** Whether the bumper menu is the open one. */
  open: boolean;
  clip: SavedClip | undefined;
  bumpers: Bumpers | null;
  sourceLabelText: string;
  prefs: PlayerPrefs;
  /** Whether a sound of the library is being tried. */
  auditioning: boolean;
  stopAudition: () => void;
  playing: boolean;
  pause: () => void;
  seek: (at: number, autoPlay?: boolean) => void;
  flushNow: () => Promise<boolean>;
}

export interface BumperStageState {
  /** The bumper hides the video, which must then not be reachable by keyboard. */
  covering: boolean;
  /** Null when there is nothing to lay over the video, or another menu is open. */
  stage: BumperStageProps | null;
  link: BumperLink;
}

/** The time of the last save that changed what the samples show; saving only the bumpers leaves it as it is. */
function useSampleRevision(clip: SavedClip | undefined, look: string): string {
  const shows = useMemo(
    () => JSON.stringify([clip?.id, look, clip?.hook_text, clip?.subtitles, clip?.cover]),
    [clip, look],
  );
  const [kept, setKept] = useState({ shows, at: clip?.updated_at ?? "" });
  if (kept.shows === shows) return kept.at;
  const at = clip?.updated_at ?? "";
  setKept({ shows, at });
  return at;
}

/** What the stage shows while the bumper menu is open, and what that menu needs to know about it. */
export function useBumperStage({
  open, clip, bumpers, sourceLabelText, prefs, auditioning, stopAudition, playing, pause, seek, flushNow,
}: BumperStageArgs): BumperStageState {
  const [position, setPosition] = useState<BumperPosition>("intro");
  const bumper = bumpers?.[position] ?? null;
  // A teaser is a part of the clip, which the stage can play itself.
  const drawn = bumper?.kind === "cuplikan" ? null : bumper;
  const look = useMemo(
    () => lookRevision(clip, clip?.source_label_on ? sourceLabelText : ""),
    [clip, sourceLabelText],
  );
  const state = useBumperPreview({ clipId: clip?.id ?? "", position, bumper: drawn, revision: look, enabled: open });
  const shown = open && drawn !== null;
  const { view, setView, covering, showCover } = useStageView({ open, shown, playing, pause });
  const sampleRevision = useSampleRevision(clip, look);

  const updatedAt = clip?.updated_at ?? "";
  const bumperPreview = state.preview;
  const onPosition = useCallback((next: BumperPosition) => {
    setPosition(next);
    showCover();
  }, [showCover]);
  const playFrom = useCallback((at: number) => seek(at, true), [seek]);
  const link = useMemo<BumperLink>(
    () => ({
      position, onPosition, updatedAt, sampleRevision, bumperPreview, onShowBumper: showCover, flushNow, playFrom, pause,
    }),
    [position, onPosition, updatedAt, sampleRevision, bumperPreview, showCover, flushNow, playFrom, pause],
  );
  const stage = { state, view, onView: setView, prefs, quiet: auditioning, onPlay: stopAudition };
  return { covering, stage: shown ? stage : null, link };
}
