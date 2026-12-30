import { useEffect, useRef, useState } from "react";
import type { PlayAllStageProps } from "./PlayAllStage";
import {
  isClipOnStage, nextMove, prepared, reasonOf, TEASER_GONE, teaserPart,
  type Move, type PlayAllArgs, type PlayAllPhase, type Run,
} from "./playAllRun";

export type { PlayAllArgs, PlayAllPhase };

export interface PlayAll {
  phase: PlayAllPhase;
  error: string | null;
  start: () => void;
  stop: () => void;
  /** Null while nothing of it is on the stage. */
  stage: PlayAllStageProps | null;
}

/** The run that is on, and how it goes from one part to the next. */
function useRun({ clipId, playback }: PlayAllArgs) {
  const [run, setRun] = useState<Run | null>(null);
  const questionsRef = useRef<AbortController | null>(null);

  const end = (ending: Run) => {
    questionsRef.current?.abort();
    setRun(null);
    // Another clip starts with its own setting.
    if (ending.wasLooping && ending.clipId === clipId) playback.setLooping(true);
  };
  const make = (move: Move) => {
    if (run === null || move === "stay") return;
    if (move === "clip") {
      setRun({ ...run, phase: "clip" });
      playback.seek(0, true);
    } else if (move === "outro") {
      setRun({ ...run, phase: "outro" });
    } else {
      if (move === "stop") playback.pause();
      if (move === "finish") playback.seek(0);
      end(run);
    }
  };
  const begin = (ready: Run) => {
    const phase = ready.introUrl === null && ready.teaser === null ? "clip" : "intro";
    setRun({ ...ready, phase });
    if (ready.introUrl === null) playback.seek(ready.teaser?.start ?? 0, true);
  };
  /** Shows that it is getting ready; the answer is only wanted while the signal is not aborted. */
  const prepare = (made: Run): AbortSignal => {
    setRun(made);
    questionsRef.current = new AbortController();
    return questionsRef.current.signal;
  };
  return { run, end, make, begin, prepare };
}

function stageOf(run: Run | null): Pick<PlayAllStageProps, "showing" | "introUrl" | "outroUrl"> | null {
  if (run === null || run.phase === "preparing") return null;
  const cover = run.phase === "outro" ? "outro" : "intro";
  return { showing: isClipOnStage(run) ? null : cover, introUrl: run.introUrl, outroUrl: run.outroUrl };
}

/** Plays the intro, the clip and the outro one after the other, in the editor. */
export function usePlayAll(args: PlayAllArgs): PlayAll {
  const { clipId, docRevision, category, interrupted, playback } = args;
  const scene = JSON.stringify([clipId, docRevision, category]);
  const [failure, setFailure] = useState<{ scene: string; text: string } | null>(null);
  const { run, end, make, begin, prepare } = useRun(args);
  const fail = (failed: Run, text: string) => {
    setFailure({ scene: failed.scene, text });
    playback.pause();
    end(failed);
  };
  // For what happens later, which must act on the state of that moment.
  const latest = useRef({ make, fail, begin });
  latest.current = { make, fail, begin };

  const start = () => {
    if (run !== null) return;
    const teaser = teaserPart(args.bumpers, args.pieces);
    setFailure(teaser === "gone" ? { scene, text: TEASER_GONE } : null);
    if (teaser === "gone") return;
    args.onStart();
    playback.pause();
    playback.setLooping(false);
    const made: Run = {
      phase: "preparing", clipId, scene, wasLooping: playback.looping, introUrl: null, outroUrl: null, teaser,
    };
    const signal = prepare(made);
    prepared(args, signal).then(
      (urls) => signal.aborted || latest.current.begin({ ...made, ...urls }),
      (error: unknown) => signal.aborted || latest.current.fail(made, reasonOf(error)),
    );
  };

  const move = run === null ? "stay" : nextMove(run, scene, interrupted, playback);
  useEffect(() => latest.current.make(move), [move, run]);
  useEffect(() => () => latest.current.make("stop"), []);

  const shown = stageOf(run);
  return {
    phase: run?.phase ?? "idle",
    error: failure?.scene === scene ? failure.text : null,
    start,
    stop: () => make("stop"),
    stage: run && shown && {
      ...shown,
      prefs: playback.prefs,
      onEnded: () => make(run.phase === "outro" ? "finish" : "clip"),
      onFailed: (reason) => fail(run, reason),
    },
  };
}
