import { useState } from "react";
import { useStartCoverJob, type CoverJob, type CoverMaterials } from "../../../api/cover";

/** What every kind of suggestion has in common: its state, and the time of its last result. */
export type CoverPart = Pick<CoverMaterials["frames"], "state" | "message" | "updated_at">;

export interface CoverTask {
  running: boolean;
  error: string | null;
  start: () => void;
}

/** True after a job stopped without a result and without a message, as when the server was restarted. */
function useVanished(part: CoverPart | undefined): boolean {
  const [last, setLast] = useState(part);
  const [vanished, setVanished] = useState(false);
  if (part !== last) {
    setLast(part);
    const stopped = last?.state === "running" && part?.state === "idle";
    setVanished(stopped ? part.updated_at === last.updated_at : vanished && part?.state === "idle");
  }
  return vanished;
}

export interface CoverTaskOptions {
  clipId: string;
  job: CoverJob;
  part: CoverPart | undefined;
  /** The server could not be asked, so a part that says "running" may be long done. */
  unreachable: boolean;
  /** Said when the job vanished. */
  stoppedText: string;
}

export function useCoverTask({ clipId, job, part, unreachable, stoppedText }: CoverTaskOptions): CoverTask {
  const { mutate, isPending, error } = useStartCoverJob(clipId);
  const vanished = useVanished(part);
  const failure = part?.state === "failed" ? part.message : null;
  const running = isPending || (part?.state === "running" && !unreachable);
  return {
    running,
    error: running ? null : (error?.message ?? failure ?? (vanished ? stoppedText : null)),
    start: () => mutate(job),
  };
}
