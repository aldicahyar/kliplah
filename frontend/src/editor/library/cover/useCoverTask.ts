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

interface TaskSource {
  part: CoverPart | undefined;
  /** The server could not be asked, so a part that says "running" may be long done. */
  unreachable: boolean;
  /** Said when the job vanished. */
  stoppedText: string;
}

export interface ServerTaskOptions extends TaskSource {
  /** How asking the server to start it is going. */
  starting: { isPending: boolean; error: Error | null };
  start: () => void;
}

/** A job of the server, from the button that starts it to its result. */
export function useServerTask({ part, unreachable, stoppedText, starting, start }: ServerTaskOptions): CoverTask {
  const vanished = useVanished(part);
  const failure = part?.state === "failed" ? part.message : null;
  const running = starting.isPending || (part?.state === "running" && !unreachable);
  return {
    running,
    error: running ? null : (starting.error?.message ?? failure ?? (vanished ? stoppedText : null)),
    start,
  };
}

export interface CoverTaskOptions extends TaskSource {
  clipId: string;
  job: CoverJob;
}

export function useCoverTask({ clipId, job, ...source }: CoverTaskOptions): CoverTask {
  const starting = useStartCoverJob(clipId);
  return useServerTask({ ...source, starting, start: () => starting.mutate(job) });
}
