import { totalSummary, type Bumpers } from "./bumperDoc";

/** How long the finished video gets with its intro and outro; nothing without them. */
export function BumperSummary({ clipS, bumpers }: { clipS: number; bumpers: Bumpers | null }) {
  const summary = totalSummary(clipS, bumpers);
  if (summary === null) return null;
  return (
    <p className="bumper-summary tabular">
      {summary.text}
      {summary.warn ? <strong> Total lebih dari 60 detik karena bumper.</strong> : null}
    </p>
  );
}
