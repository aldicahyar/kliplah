import type { SplitShot } from "../../api/split";
import { LAYOUT_LABELS, type LayoutSegment } from "../../lib/layoutEdit";
import { readPeople, samePeople, type SplitPerson } from "../../lib/peopleSplit";
import { MIN_PIECE_S, type TimeRange } from "../../lib/splitApply";

/** A camera picture the split can be used on as well. */
export interface SplitOffer {
  id: string;
  ranges: TimeRange[];
  /** Where it starts in the clip, in seconds. */
  at: number;
  pictureUrl: string | null;
  layoutLabel: string;
  similar: boolean;
  checked: boolean;
}

export interface SplitTargetsInput {
  shots: SplitShot[];
  segments: LayoutSegment[];
  part: TimeRange;
  /** The moment of the picture people were picked on. */
  at: number;
  /** The people of the part when the window opened. */
  initial: SplitPerson[];
}

const SAME_PEOPLE_TOLERANCE = 0.0005;
const REST_LABEL = "Sisa gambar ini";

function overlapS(a: TimeRange, b: TimeRange): number {
  return Math.min(a.end, b.end) - Math.max(a.start, b.start);
}

function shotAt(shots: SplitShot[], at: number): SplitShot | undefined {
  const last = shots[shots.length - 1];
  return shots.find((shot) => at >= shot.start && at < shot.end) ?? (last && at >= last.end ? last : undefined);
}

/** Parts that show for a noticeable time during `range` and can be split. */
function partsIn(segments: LayoutSegment[], range: TimeRange): LayoutSegment[] {
  return segments.filter((seg) => seg.layout !== "stack" && overlapS(seg, range) >= MIN_PIECE_S);
}

function restOffer(shot: SplitShot, part: TimeRange, segments: LayoutSegment[]): SplitOffer | null {
  const ranges = [
    { start: shot.start, end: Math.min(shot.end, part.start) },
    { start: Math.max(shot.start, part.end), end: shot.end },
  ].filter((range) => partsIn(segments, range).length > 0);
  if (ranges.length === 0) return null;
  return {
    id: `rest-${shot.id}`, ranges, at: ranges[0].start, pictureUrl: shot.picture_url,
    layoutLabel: REST_LABEL, similar: true, checked: false,
  };
}

function shotOffer(
  shot: SplitShot,
  similar: boolean,
  segments: LayoutSegment[],
  initial: SplitPerson[],
): SplitOffer | null {
  const range = { start: shot.start, end: shot.end };
  const parts = partsIn(segments, range);
  if (parts.length === 0) return null;
  const isSplitOtherwise = parts.some(
    (seg) => seg.layout === "people_split" && !samePeople(readPeople(seg.params), initial, SAME_PEOPLE_TOLERANCE),
  );
  const longest = parts.reduce((a, b) => (overlapS(b, range) > overlapS(a, range) ? b : a));
  return {
    id: `shot-${shot.id}`, ranges: [range], at: shot.start, pictureUrl: shot.picture_url,
    layoutLabel: LAYOUT_LABELS[longest.layout], similar, checked: similar && !isSplitOtherwise,
  };
}

/** Where the split goes: the camera picture on screen, and the others it can be used on. */
export function splitTargets({ shots, segments, part, at, initial }: SplitTargetsInput): {
  own: TimeRange;
  offers: SplitOffer[];
} {
  const shown = shotAt(shots, at);
  const own = shown
    ? { start: Math.max(shown.start, part.start), end: Math.min(shown.end, part.end) }
    : { start: part.start, end: part.end };
  const offers = shots.map((shot) =>
    shot === shown
      ? restOffer(shot, part, segments)
      : shotOffer(shot, shown?.similar.includes(shot.id) ?? false, segments, initial),
  );
  return { own, offers: offers.filter((offer) => offer !== null) };
}
