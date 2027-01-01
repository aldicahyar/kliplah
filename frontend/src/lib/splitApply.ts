import { clamp } from "./framing";
import type { LayoutSegment } from "./layoutEdit";
import { ZOOM_LIMITS, readPeople, samePeople, type SplitPerson } from "./peopleSplit";

/** Seconds in the clip's own time. */
export interface TimeRange {
  start: number;
  end: number;
}

export type SplitAction =
  | { type: "applyPeopleSplit"; ranges: TimeRange[]; people: SplitPerson[] }
  | { type: "setSplitPerson"; index: number; person: number; value: SplitPerson }
  | { type: "moveSplitPerson"; index: number; from: number; to: number };

/** Nothing shorter is cut off a part: it would flash by. */
export const MIN_PIECE_S = 0.2;
const TIME_TOLERANCE_S = 1e-6;

function r3(value: number): number {
  return Math.round(value * 1000) / 1000;
}

export function isTooShort(seconds: number): boolean {
  return seconds < MIN_PIECE_S - TIME_TOLERANCE_S;
}

/** `t`, or the edge of the part around it when a cut there would leave too short a piece. */
function snapToPart(segments: LayoutSegment[], t: number): number {
  const time = r3(t);
  const seg = segments.find((s) => time > s.start && time < s.end);
  if (!seg) return time;
  const before = time - seg.start;
  const after = seg.end - time;
  if (!isTooShort(Math.min(before, after))) return time;
  return before <= after ? seg.start : seg.end;
}

/** The pieces of `seg` once `range` shows `people`; `seg` itself when it stays as it is. */
function splitSegment(seg: LayoutSegment, range: TimeRange, people: SplitPerson[]): LayoutSegment[] {
  const start = Math.max(seg.start, range.start);
  const end = Math.min(seg.end, range.end);
  // A part with a second video would lose it.
  if (end - start <= TIME_TOLERANCE_S || seg.layout === "stack") return [seg];
  if (seg.layout === "people_split" && samePeople(readPeople(seg.params), people)) return [seg];
  const chosen: LayoutSegment = {
    ...seg,
    start,
    end,
    layout: "people_split",
    params: { people: people.map((person) => ({ ...person })) },
    user_override: true,
  };
  const pieces = [chosen];
  if (start > seg.start) {
    // The transition belongs to the start of the part.
    delete chosen.transition;
    pieces.unshift({ ...seg, end: start, params: { ...seg.params } });
  }
  if (end < seg.end) {
    const rest = { ...seg, start: end, params: { ...seg.params } };
    delete rest.transition;
    pieces.push(rest);
  }
  return pieces;
}

/** Show `people` during `ranges`, cutting parts where a range starts or ends inside them. */
export function applyPeopleSplit(
  segments: LayoutSegment[],
  ranges: TimeRange[],
  people: SplitPerson[],
): LayoutSegment[] {
  let out = segments;
  for (const range of ranges) {
    const snapped = { start: snapToPart(out, range.start), end: snapToPart(out, range.end) };
    if (isTooShort(snapped.end - snapped.start)) continue;
    const next = out.flatMap((seg) => splitSegment(seg, snapped, people));
    if (next.length !== out.length || next.some((seg, i) => seg !== out[i])) out = next;
  }
  return out;
}

function withinLimits({ x, y, zoom }: SplitPerson): SplitPerson {
  return { x: clamp(x, 0, 1), y: clamp(y, 0, 1), zoom: clamp(zoom, ...ZOOM_LIMITS) };
}

function changePeople(
  segments: LayoutSegment[],
  index: number,
  change: (people: SplitPerson[]) => SplitPerson[],
): LayoutSegment[] {
  const seg = segments[index];
  if (seg?.layout !== "people_split") return segments;
  const before = readPeople(seg.params);
  const people = change(before);
  if (samePeople(before, people)) return segments;
  return segments.map((s, i) => (i === index ? { ...s, params: { ...s.params, people }, user_override: true } : s));
}

function movePerson(people: SplitPerson[], from: number, to: number): SplitPerson[] {
  if (people[from] === undefined || people[to] === undefined) return people;
  const rest = people.filter((_, i) => i !== from);
  return [...rest.slice(0, to), people[from], ...rest.slice(to)];
}

/** The same array when nothing changes. */
export function applySplitAction(segments: LayoutSegment[], action: SplitAction): LayoutSegment[] {
  switch (action.type) {
    case "applyPeopleSplit":
      return applyPeopleSplit(segments, action.ranges, action.people);
    case "setSplitPerson":
      return changePeople(segments, action.index, (people) =>
        people.map((person, i) => (i === action.person ? withinLimits(action.value) : person)),
      );
    case "moveSplitPerson":
      return changePeople(segments, action.index, (people) => movePerson(people, action.from, action.to));
  }
}
