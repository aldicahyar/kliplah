import type { SplitShot } from "../../api/split";
import { LAYOUT_LABELS, type LayoutSegment } from "../../lib/layoutEdit";
import type { PersonName } from "../../lib/nameLabel";
import { readPeople, samePeople, type SplitPerson } from "../../lib/peopleSplit";
import { MIN_PIECE_S, type TimeRange } from "../../lib/splitApply";
import { partsIn, restOffer, shotAt, type SplitOffer } from "../split/splitTargets";

export interface NameTargetsInput {
  shots: SplitShot[];
  segments: LayoutSegment[];
  part: TimeRange;
  at: number;
  initial: PersonName[];
  splitPeople?: SplitPerson[];
  isStack?: boolean;
}

const SAME_PEOPLE_TOLERANCE = 0.0005;

function overlapS(a: TimeRange, b: TimeRange): number {
  return Math.min(a.end, b.end) - Math.max(a.start, b.start);
}

function cleanPair(name: string | undefined, role: string | undefined): PersonName {
  return { name: (name ?? "").trim(), role: (role ?? "").trim() };
}

function samePair(a: PersonName, b: PersonName): boolean {
  return a.name === b.name && a.role === b.role;
}

function singleOffer(
  shot: SplitShot,
  similar: boolean,
  segments: LayoutSegment[],
  initial: PersonName,
): SplitOffer | null {
  const range = { start: shot.start, end: shot.end };
  const parts = partsIn(segments, range).filter((seg) => seg.layout !== "people_split");
  if (parts.length === 0) return null;
  const existing = parts
    .map((seg) => cleanPair(seg.person?.name, seg.person?.role))
    .filter((pair) => pair.name.length > 0);
  const diff = existing.find((pair) => !samePair(pair, initial));
  const longest = parts.reduce((a, b) => (overlapS(b, range) > overlapS(a, range) ? b : a));
  return {
    id: `shot-${shot.id}`,
    ranges: [range],
    at: shot.start,
    pictureUrl: shot.picture_url,
    layoutLabel: LAYOUT_LABELS[longest.layout],
    similar,
    checked: similar && !diff,
    note: diff ? diff.name : null,
  };
}

function splitOffer(
  shot: SplitShot,
  similar: boolean,
  segments: LayoutSegment[],
  splitPeople: SplitPerson[],
  initial: PersonName[],
): SplitOffer | null {
  const range = { start: shot.start, end: shot.end };
  const parts = segments.filter(
    (seg) =>
      seg.layout === "people_split" &&
      overlapS(seg, range) >= MIN_PIECE_S &&
      samePeople(readPeople(seg.params), splitPeople, SAME_PEOPLE_TOLERANCE),
  );
  if (parts.length === 0) return null;
  let diffNote: string | null = null;
  for (const seg of parts) {
    const people = readPeople(seg.params);
    const hasAny = people.some((p) => (p.name ?? "").trim().length > 0);
    if (!hasAny) continue;
    const isSame = people.every((p, idx) => samePair(cleanPair(p.name, p.role), initial[idx] ?? { name: "", role: "" }));
    if (!isSame) {
      diffNote = people.map((p) => (p.name ?? "").trim()).filter(Boolean).join(", ");
      break;
    }
  }
  return {
    id: `shot-${shot.id}`,
    ranges: [range],
    at: shot.start,
    pictureUrl: shot.picture_url,
    layoutLabel: LAYOUT_LABELS.people_split,
    similar,
    checked: similar && diffNote === null,
    note: diffNote,
  };
}

/** Where a name edit goes: the camera shot on screen plus matching ordinary or split-screen shots. */
export function nameTargets({
  shots,
  segments,
  part,
  at,
  initial,
  splitPeople,
  isStack = false,
}: NameTargetsInput): { own: TimeRange; offers: SplitOffer[] } {
  if (isStack) return { own: { start: part.start, end: part.end }, offers: [] };
  const shown = shotAt(shots, at);
  const own = shown
    ? { start: Math.max(shown.start, part.start), end: Math.min(shown.end, part.end) }
    : { start: part.start, end: part.end };
  const isSplit = Array.isArray(splitPeople) && splitPeople.length >= 2;
  const offers = shots.map((shot) => {
    if (shot === shown) return restOffer(shot, part, segments);
    const similar = shown?.similar.includes(shot.id) ?? false;
    return isSplit
      ? splitOffer(shot, similar, segments, splitPeople, initial)
      : singleOffer(shot, similar, segments, cleanPair(initial[0]?.name, initial[0]?.role));
  });
  return { own, offers: offers.filter((offer) => offer !== null) };
}
