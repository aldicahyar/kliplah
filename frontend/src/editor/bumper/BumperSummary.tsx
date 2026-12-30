import { totalSummary, type Bumpers } from "./bumperDoc";
import type { PlayAll } from "./usePlayAll";

export interface BumperSummaryProps {
  clipS: number;
  bumpers: Bumpers | null;
  playAll?: Pick<PlayAll, "phase" | "error" | "start" | "stop">;
}

function PlayAllButton({ phase, error, start, stop }: NonNullable<BumperSummaryProps["playAll"]>) {
  const idle = phase === "idle";
  return (
    <>
      <button type="button" className="editor-btn" onClick={idle ? start : stop}>
        {idle ? "Putar semua" : "Berhenti"}
      </button>
      <span role="status">{phase === "preparing" ? "Menyiapkan bumper..." : null}</span>
      {error !== null ? (
        <span className="editor-field-error" role="alert">
          {error}
        </span>
      ) : null}
    </>
  );
}

/** How long the finished video gets with its intro and outro, and a way to see it all; nothing without them. */
export function BumperSummary({ clipS, bumpers, playAll }: BumperSummaryProps) {
  const summary = totalSummary(clipS, bumpers);
  if (summary === null) return null;
  return (
    <div className="bumper-summary">
      <p className="tabular">
        {summary.text}
        {summary.warn ? <strong> Total lebih dari 60 detik karena bumper.</strong> : null}
      </p>
      {playAll ? <PlayAllButton {...playAll} /> : null}
    </div>
  );
}
