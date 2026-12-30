import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ClipPiece, ClipWithStyleOut } from "../../api/clips";
import type { CoverLink } from "../library/CoverLibrary";
import type { CoverStageProps, CoverView } from "./CoverStage";
import { coverState, type CoverSpec } from "./coverDoc";
import { useCoverPreview } from "./useCoverPreview";

type SavedLook = Pick<ClipWithStyleOut, "aspect" | "effective_style" | "layout_segments" | "pieces">;

export interface CoverStageArgs {
  /** Whether the cover menu is the open one. */
  open: boolean;
  clip: (SavedLook & Pick<ClipWithStyleOut, "id" | "updated_at">) | undefined;
  cover: CoverSpec | null;
  pieces: ClipPiece[];
  sourceLabelText: string;
  playing: boolean;
  pause: () => void;
  flushNow: () => Promise<boolean>;
}

export interface CoverStageState {
  /** The cover hides the video, which must then not be reachable by keyboard. */
  covering: boolean;
  /** Null when there is no cover to show, or another menu is open. */
  stage: CoverStageProps | null;
  link: CoverLink;
}

/**
 * What the server takes from the saved clip to draw a cover. Not `updated_at`: the cover is saved by itself soon
 * after every change, and asking again then would throw away the picture that is almost ready.
 */
function lookRevision(clip: SavedLook | undefined, sourceLabelText: string): string {
  if (!clip) return "";
  return JSON.stringify([clip.aspect, clip.effective_style, clip.layout_segments, clip.pieces, sourceLabelText]);
}

/** What the stage shows while the cover menu is open, and what that menu needs to know about it. */
export function useCoverStage({
  open, clip, cover, pieces, sourceLabelText, playing, pause, flushNow,
}: CoverStageArgs): CoverStageState {
  const [view, setView] = useState<CoverView>("cover");
  const needsFrame = coverState(cover, pieces) === "needs_frame";
  const updatedAt = clip?.updated_at ?? "";
  const revision = useMemo(() => lookRevision(clip, sourceLabelText), [clip, sourceLabelText]);
  const state = useCoverPreview({
    clipId: clip?.id ?? "",
    cover,
    revision,
    enabled: open && !needsFrame,
  });

  const shown = open && cover !== null;
  const covering = shown && view === "cover";
  const coveringRef = useRef(covering);
  coveringRef.current = covering;

  useEffect(() => {
    if (covering) pause();
  }, [covering, pause]);
  useEffect(() => {
    // Wherever playing was started: sound must not run behind a still picture.
    if (playing && coveringRef.current) setView("video");
  }, [playing]);
  useEffect(() => {
    if (!open) setView("cover");
  }, [open]);

  const onShowCover = useCallback(() => setView("cover"), []);
  const coverPreview = state.preview;
  const link = useMemo<CoverLink>(
    () => ({ sourceLabelText, updatedAt, coverPreview, onShowCover, flushNow }),
    [sourceLabelText, updatedAt, coverPreview, onShowCover, flushNow],
  );
  return { covering, stage: shown ? { state, needsFrame, view, onView: setView } : null, link };
}
