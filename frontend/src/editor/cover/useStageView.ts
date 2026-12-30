import { useCallback, useEffect, useRef, useState } from "react";

/** "cover": what the menu lays over the video. */
export type StageView = "cover" | "video";

export interface StageViewArgs {
  /** Whether the menu that brings its own picture is the open one. */
  open: boolean;
  /** Whether it has something to lay over the video. */
  shown: boolean;
  playing: boolean;
  pause: () => void;
}

/** What the stage shows while a menu can cover the video; playing the video always uncovers it. */
export function useStageView({ open, shown, playing, pause }: StageViewArgs) {
  const [view, setView] = useState<StageView>("cover");
  const covering = shown && view === "cover";
  const coveringRef = useRef(covering);
  coveringRef.current = covering;

  useEffect(() => {
    if (covering) pause();
  }, [covering, pause]);
  useEffect(() => {
    // Wherever playing was started: sound must not run behind the cover.
    if (playing && coveringRef.current) setView("video");
  }, [playing]);
  useEffect(() => {
    if (!open) setView("cover");
  }, [open]);

  const showCover = useCallback(() => setView("cover"), []);
  return { view, setView, covering, showCover };
}
