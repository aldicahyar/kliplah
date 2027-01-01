import { clamp, type PixelBox, type SourceSize } from "../../lib/framing";
import {
  MAX_PEOPLE,
  MIN_PEOPLE,
  facePoint,
  nudgePerson,
  personAt,
  placePerson,
  splitParts,
  zoomPerson,
  type FaceBox,
  type Point,
  type SplitPerson,
} from "../../lib/peopleSplit";
import type { OutputCanvas } from "../canvas";

/** Someone in the picker, with what is needed to frame them anew once the number of people changes. */
export interface DraftEntry {
  id: number;
  person: SplitPerson;
  point: Point;
  face: FaceBox | null;
  isZoomed: boolean;
  isMoved: boolean;
}

export interface SplitDraft {
  entries: DraftEntry[];
  selected: number | null;
  /** The last click wanted one person too many. */
  isFull: boolean;
  nextId: number;
}

/** What the people are framed for; the faces are only hints and may still be on their way. */
export interface DraftFrame {
  src: SourceSize;
  canvas: OutputCanvas;
  faces: FaceBox[];
}

export type DraftAction =
  | { type: "add"; point: Point; face: FaceBox | null }
  | { type: "remove"; index: number }
  | { type: "move"; from: number; to: number }
  | { type: "pan"; index: number; dx: number; dy: number }
  | { type: "place"; index: number; x: number; y: number }
  | { type: "zoom"; index: number; value: number }
  | { type: "select"; index: number };

/** How far around a face a click still means that person, in face widths and heights. */
const REACH_SIDE = 1;
const REACH_UP = 0.5;
const REACH_DOWN = 3;

function faceMiddle(face: FaceBox): Point {
  return { x: (face.x0 + face.x1) / 2, y: (face.y0 + face.y1) / 2 };
}

/**
 * Index of the face a click at `point` means: the nearest of those within reach.
 * A face that is `taken` does not reach sideways, where someone who was not found may sit.
 */
export function faceAt(
  point: Point,
  faces: FaceBox[],
  src: SourceSize,
  taken: (number | null)[] = [],
): number | null {
  let nearest: number | null = null;
  let nearestDistance = Infinity;
  for (const [index, face] of faces.entries()) {
    const isTaken = typeof taken[index] === "number";
    const side = isTaken ? 0 : REACH_SIDE * (face.x1 - face.x0);
    const height = face.y1 - face.y0;
    const isNear =
      point.x >= face.x0 - side &&
      point.x <= face.x1 + side &&
      point.y >= face.y0 - REACH_UP * height &&
      point.y <= face.y1 + REACH_DOWN * height;
    const middle = faceMiddle(face);
    const distance = Math.hypot((point.x - middle.x) * src.width, (point.y - middle.y) * src.height);
    if (isNear && distance < nearestDistance) {
      nearest = index;
      nearestDistance = distance;
    }
  }
  return nearest;
}

/** Parts for `count` people; a single one is framed as the first of two. */
export function draftParts(count: number, canvas: OutputCanvas): PixelBox[] {
  return splitParts(clamp(count, MIN_PEOPLE, MAX_PEOPLE), canvas);
}

export function startDraft(people: SplitPerson[]): SplitDraft {
  const entries = people.map((person, id) => ({
    id,
    person,
    point: { x: person.x, y: person.y },
    face: null,
    // Nobody knows how the saved crops came about, so they stay as they are.
    isZoomed: true,
    isMoved: true,
  }));
  return { entries, selected: entries.length > 0 ? 0 : null, isFull: false, nextId: entries.length };
}

/** For each face, the index of the person in the draft who has it. */
export function takenFaces(entries: DraftEntry[], { src, canvas, faces }: DraftFrame): (number | null)[] {
  const parts = draftParts(entries.length, canvas);
  const faceOf = entries.map(({ person, point, face, isMoved }, i) => {
    const chosen = face ? faceMiddle(face) : point;
    return faceAt(isMoved ? facePoint(person, parts[i], src) : chosen, faces, src);
  });
  return faces.map((_, index) => {
    const owner = faceOf.indexOf(index);
    return owner === -1 ? null : owner;
  });
}

function reframe(entries: DraftEntry[], { src, canvas }: DraftFrame): DraftEntry[] {
  const parts = draftParts(entries.length, canvas);
  return entries.map((entry, i) => {
    const { person } = entry;
    if (entry.isZoomed) return entry;
    const fresh = personAt(entry.point, entry.face, parts.length, parts[i], src);
    return { ...entry, person: entry.isMoved ? zoomPerson(person, fresh.zoom) : fresh };
  });
}

function addPerson(state: SplitDraft, point: Point, face: FaceBox | null, frame: DraftFrame): SplitDraft {
  const owner = face ? takenFaces(state.entries, frame)[frame.faces.indexOf(face)] : null;
  if (typeof owner === "number") return { ...state, selected: owner, isFull: false };
  if (state.entries.length >= MAX_PEOPLE) return { ...state, isFull: true };
  const count = draftParts(state.entries.length + 1, frame.canvas).length;
  const part = draftParts(count, frame.canvas)[state.entries.length];
  const person = personAt(point, face, count, part, frame.src);
  const entry = { id: state.nextId, person, point, face, isZoomed: false, isMoved: false };
  return {
    entries: reframe([...state.entries, entry], frame),
    selected: state.entries.length,
    isFull: false,
    nextId: state.nextId + 1,
  };
}

function removePerson(state: SplitDraft, index: number, frame: DraftFrame): SplitDraft {
  const left = state.entries.filter((_, i) => i !== index);
  if (left.length === state.entries.length) return state;
  const entries = reframe(left, frame);
  return { ...state, entries, selected: entries.length > 0 ? Math.min(index, entries.length - 1) : null, isFull: false };
}

function movePerson(state: SplitDraft, from: number, to: number): SplitDraft {
  const moved = state.entries[from];
  if (!moved || !state.entries[to]) return state;
  const rest = state.entries.filter((_, i) => i !== from);
  return { ...state, entries: [...rest.slice(0, to), moved, ...rest.slice(to)], selected: to, isFull: false };
}

function changePerson(
  state: SplitDraft,
  index: number,
  frame: DraftFrame,
  change: (entry: DraftEntry, part: PixelBox) => Partial<DraftEntry>,
): SplitDraft {
  const part = draftParts(state.entries.length, frame.canvas)[index];
  const entries = state.entries.map((entry, i) => (i === index ? { ...entry, ...change(entry, part) } : entry));
  return { ...state, entries, selected: state.entries[index] ? index : state.selected, isFull: false };
}

export function reduceDraft(state: SplitDraft, action: DraftAction, frame: DraftFrame): SplitDraft {
  const { src } = frame;
  switch (action.type) {
    case "add":
      return addPerson(state, action.point, action.face, frame);
    case "remove":
      return removePerson(state, action.index, frame);
    case "move":
      return movePerson(state, action.from, action.to);
    case "pan":
      return changePerson(state, action.index, frame, ({ person }, part) => ({
        person: nudgePerson(person, action.dx, action.dy, part, src),
        isMoved: true,
      }));
    case "place":
      return changePerson(state, action.index, frame, ({ person }, part) => ({
        person: placePerson(person, action, part, src),
        isMoved: true,
      }));
    case "zoom":
      return changePerson(state, action.index, frame, ({ person }) => ({
        person: zoomPerson(person, action.value),
        isZoomed: true,
      }));
    case "select":
      return { ...state, selected: state.entries[action.index] ? action.index : null, isFull: false };
  }
}
