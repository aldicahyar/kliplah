import { parseLayoutSegments, type LayoutSegment } from "./layoutEdit";
import type { PersonName } from "./nameLabel";
import { readPeople, type SplitPerson } from "./peopleSplit";
import { changeRanges, type TimeRange } from "./splitApply";

function cleanName(value: string): string {
  return value.trim().replace(/\s+/g, " ");
}

function samePersonName(a: PersonName | undefined, b: PersonName | undefined): boolean {
  return (a?.name ?? "") === (b?.name ?? "") && (a?.role ?? "") === (b?.role ?? "");
}

function withSingleName(seg: LayoutSegment, raw: PersonName): LayoutSegment {
  const name = cleanName(raw.name);
  const role = cleanName(raw.role);
  if (!name) {
    if (!seg.person) return seg;
    const next = { ...seg };
    delete next.person;
    return { ...next, user_override: true };
  }
  const person: PersonName = { name, role };
  if (samePersonName(seg.person, person)) return seg;
  return { ...seg, person, user_override: true };
}

function withSplitNames(seg: LayoutSegment, names: PersonName[]): LayoutSegment {
  const existing = readPeople(seg.params);
  if (existing.length !== names.length) return seg;
  let changed = false;
  const nextPeople: SplitPerson[] = existing.map((person, idx) => {
    const name = cleanName(names[idx].name);
    const role = cleanName(names[idx].role);
    const prevName = person.name ?? "";
    const prevRole = person.role ?? "";
    if (name === prevName && role === prevRole) return person;
    changed = true;
    const next: SplitPerson = { x: person.x, y: person.y, zoom: person.zoom };
    if (name) {
      next.name = name;
      if (role) next.role = role;
    }
    return next;
  });
  if (!changed) return seg;
  return { ...seg, params: { ...seg.params, people: nextPeople }, user_override: true };
}

/**
 * Apply `names` across `ranges` in one document step.
 * One entry names ordinary parts (including `stack`); 2-3 entries update matching `people_split` parts only.
 */
export function applyNames(
  segments: LayoutSegment[],
  ranges: TimeRange[],
  names: PersonName[],
): LayoutSegment[] {
  if (names.length === 1) {
    return changeRanges(segments, ranges, (seg) =>
      seg.layout === "people_split" ? seg : withSingleName(seg, names[0]),
    );
  }
  if (names.length === 2 || names.length === 3) {
    return changeRanges(segments, ranges, (seg) =>
      seg.layout === "people_split" ? withSplitNames(seg, names) : seg,
    );
  }
  return segments;
}

/** Split `next` at named non-split segment edges from `prev` and copy their `person` onto those slices. */
export function carryNames(prev: LayoutSegment[], next: LayoutSegment[]): LayoutSegment[] {
  const spans = prev.filter(
    (seg) => seg.layout !== "people_split" && seg.person && seg.person.name.trim().length > 0,
  );
  if (spans.length === 0) return next;
  let out = next;
  for (const span of spans) {
    const person = span.person;
    if (!person) continue;
    out = changeRanges(out, [{ start: span.start, end: span.end }], (seg) => ({
      ...seg,
      person: { ...person },
      user_override: true,
    }));
  }
  return out;
}

/** `carryNames` for callers that hold saved segments; without names `next` stays exactly as it was. */
export function keepSavedNames(saved: unknown, next: unknown[]): unknown[] {
  const previous = Array.isArray(saved) ? parseLayoutSegments(saved) : [];
  return previous.some((seg) => seg.person) ? carryNames(previous, parseLayoutSegments(next)) : next;
}
