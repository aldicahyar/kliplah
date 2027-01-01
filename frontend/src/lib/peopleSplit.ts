import limits from "../../../shared/people_split.json";
import type { components } from "../api/schema";
import { isWideCanvas, type OutputCanvas } from "../editor/canvas";
import { areaCut, clamp, clampPos, even, r4, windowBase, windowSize, type PixelBox, type SourceSize } from "./framing";
import { roundHalfToEven } from "./roundHalfToEven";

/** One person of a split picture: the middle of their crop as a share of the source, its enlargement, and optional label name. */
export interface SplitPerson {
  x: number;
  y: number;
  zoom: number;
  name?: string;
  role?: string;
}

export type FaceBox = components["schemas"]["CoverFace"];

export interface Point {
  x: number;
  y: number;
}

export const MIN_PEOPLE: number = limits.min_people;
export const MAX_PEOPLE: number = limits.max_people;
export const ZOOM_LIMITS: readonly [number, number] = [limits.zoom[0], limits.zoom[1]];

/** Share of the part's height a clicked face takes, and where its middle lands. */
const FACE_HEIGHT_SHARE = 0.34;
const FACE_MIDDLE_Y = 0.42;
/** Enlargement of someone without a found face: a smaller part needs a closer crop. */
const ZOOM_WITHOUT_FACE = { two: 1.5, three: 2.5 } as const;
/** A face layout shows the source this tall at most; a split is not enlarged beyond it by itself. */
const FACE_LAYOUT_HEIGHT_PX = 1920;

function r2(value: number): number {
  return Math.round(value * 100) / 100;
}

function isShare(value: unknown, min: number, max: number): value is number {
  return typeof value === "number" && value >= min && value <= max;
}

function readPerson(raw: unknown): SplitPerson | null {
  if (typeof raw !== "object" || raw === null) return null;
  if (!("x" in raw) || !("y" in raw) || !("zoom" in raw)) return null;
  const { x, y, zoom } = raw;
  if (!isShare(x, 0, 1) || !isShare(y, 0, 1) || !isShare(zoom, ...ZOOM_LIMITS)) return null;
  const nameRaw = "name" in raw && typeof raw.name === "string" ? raw.name.trim() : "";
  const roleRaw = "role" in raw && typeof raw.role === "string" ? raw.role.trim() : "";
  if (!nameRaw) return { x, y, zoom };
  return roleRaw ? { x, y, zoom, name: nameRaw, role: roleRaw } : { x, y, zoom, name: nameRaw };
}

/** The people of a split part; damaged data gives none, so that nothing is drawn from half of it. */
export function readPeople(params: Record<string, unknown>): SplitPerson[] {
  const { people } = params;
  if (!Array.isArray(people) || people.length < MIN_PEOPLE || people.length > MAX_PEOPLE) return [];
  const read = people.map(readPerson).filter((person) => person !== null);
  return read.length === people.length ? read : [];
}

/** Who is drawn for a part of `layout`; without anyone it is shown like any whole picture. */
export function shownPeople(layout: string, params: Record<string, unknown>): SplitPerson[] {
  return layout === "people_split" ? readPeople(params) : [];
}

export function samePeople(a: SplitPerson[], b: SplitPerson[], tolerance = 1e-9): boolean {
  return (
    a.length === b.length &&
    a.every((person, i) =>
      [person.x - b[i].x, person.y - b[i].y, person.zoom - b[i].zoom].every((gap) => Math.abs(gap) <= tolerance),
    )
  );
}

export function sameNames(a: SplitPerson[], b: SplitPerson[]): boolean {
  return (
    a.length === b.length &&
    a.every((person, i) => (person.name ?? "") === (b[i].name ?? "") && (person.role ?? "") === (b[i].role ?? ""))
  );
}

/** Parts of the canvas, top to bottom or, on a wide canvas, left to right; the last takes the rounding. */
export function splitParts(count: number, canvas: OutputCanvas): PixelBox[] {
  const isWide = isWideCanvas(canvas);
  const total = isWide ? canvas.width : canvas.height;
  const side = even(total / count);
  return Array.from({ length: count }, (_, i) => {
    const start = side * i;
    const length = i === count - 1 ? total - start : side;
    return isWide
      ? { x: start, y: 0, width: length, height: canvas.height }
      : { x: 0, y: start, width: canvas.width, height: length };
  });
}

/** Part, source crop, and placed box inside each split region (honouring `canvas.full` under a title panel). */
export function personCuts(
  people: SplitPerson[],
  src: SourceSize,
  canvas: OutputCanvas,
): Array<{ part: PixelBox; crop: PixelBox; box: PixelBox }> {
  const parts = splitParts(people.length, canvas);
  const fullParts = canvas.full ? splitParts(people.length, canvas.full) : null;
  const bounds: PixelBox = { x: 0, y: 0, width: src.width, height: src.height };
  return people.map((person, i) => {
    const part = parts[i];
    if (!fullParts) {
      return {
        part,
        crop: personCrop(person, part, src),
        box: { x: 0, y: 0, width: part.width, height: part.height },
      };
    }
    const win = personCrop(person, fullParts[i], src);
    const cut = areaCut(win, bounds, { width: part.width, height: part.height });
    return { part, crop: cut.crop, box: cut.box };
  });
}

/** Part of the source that `person` shows, in source pixels, the same as the render cuts out. */
export function personCrop(person: SplitPerson, part: PixelBox, src: SourceSize): PixelBox {
  const { width, height } = windowSize(src, part, person.zoom);
  return {
    x: clampPos(roundHalfToEven(person.x * src.width - width / 2), src.width - width),
    y: clampPos(roundHalfToEven(person.y * src.height - height / 2), src.height - height),
    width,
    height,
  };
}

/** Keep the crop inside the source while keeping optional name/role fields intact. */
function keepInside(person: SplitPerson, part: PixelBox, src: SourceSize): SplitPerson {
  const zoom = r2(clamp(person.zoom, ...ZOOM_LIMITS));
  const { width, height } = windowSize(src, part, zoom);
  const halfX = width / 2 / src.width;
  const halfY = height / 2 / src.height;
  return {
    ...person,
    x: r4(clamp(person.x, halfX, 1 - halfX)),
    y: r4(clamp(person.y, halfY, 1 - halfY)),
    zoom,
  };
}

/**
 * Crop for a click on `point`, made to fit `face` when one was found there.
 * Its middle is kept even where the crop must be moved inside the picture: another ratio needs less moving.
 */
export function personAt(
  point: Point,
  face: FaceBox | null,
  count: number,
  part: PixelBox,
  src: SourceSize,
): SplitPerson {
  const baseHeight = windowBase(src, part).height;
  const withoutFace = count > MIN_PEOPLE ? ZOOM_WITHOUT_FACE.three : ZOOM_WITHOUT_FACE.two;
  const wanted = face
    ? (baseHeight * FACE_HEIGHT_SHARE) / ((face.y1 - face.y0) * src.height)
    : withoutFace;
  const zoom = clamp(wanted, 1, Math.max(1, FACE_LAYOUT_HEIGHT_PX / part.height));
  const middle = face ? { x: (face.x0 + face.x1) / 2, y: (face.y0 + face.y1) / 2 } : point;
  const belowMiddle = ((0.5 - FACE_MIDDLE_Y) * baseHeight) / zoom / src.height;
  return { x: r4(clamp(middle.x, 0, 1)), y: r4(clamp(middle.y + belowMiddle, 0, 1)), zoom: r2(zoom) };
}

/** Drag the picture of `person` by canvas pixels; uses `shown` when a title panel widens the crop. */
export function panPerson(
  person: SplitPerson,
  dx: number,
  dy: number,
  part: PixelBox,
  src: SourceSize,
  shown?: { crop: PixelBox; box: PixelBox },
): SplitPerson {
  const start = keepInside(person, part, src);
  const scaleX = shown ? shown.crop.width / shown.box.width : windowSize(src, part, start.zoom).width / part.width;
  const scaleY = shown ? shown.crop.height / shown.box.height : windowSize(src, part, start.zoom).height / part.height;
  return keepInside(
    {
      ...start,
      x: start.x - (dx * scaleX) / src.width,
      y: start.y - (dy * scaleY) / src.height,
    },
    part,
    src,
  );
}

/** Put the middle of the crop at `x`, `y`, as far as the picture reaches. */
export function placePerson(
  person: SplitPerson,
  { x, y }: Point,
  part: PixelBox,
  src: SourceSize,
): SplitPerson {
  return keepInside({ ...person, x, y }, part, src);
}

/** Move the crop by shares of the picture, from where it is shown now. */
export function nudgePerson(
  person: SplitPerson,
  dx: number,
  dy: number,
  part: PixelBox,
  src: SourceSize,
): SplitPerson {
  const shown = keepInside(person, part, src);
  return keepInside({ ...shown, x: shown.x + dx, y: shown.y + dy }, part, src);
}

/** Where the face of someone framed by `personAt` is. */
export function facePoint(person: SplitPerson, part: PixelBox, src: SourceSize): Point {
  const { height } = personCrop(person, part, src);
  return { x: person.x, y: person.y - ((0.5 - FACE_MIDDLE_Y) * height) / src.height };
}

export function zoomPerson(person: SplitPerson, zoom: number): SplitPerson {
  return { ...person, zoom: r2(clamp(zoom, ...ZOOM_LIMITS)) };
}

/** Index of the part under a canvas point; a point outside the canvas belongs to the nearest part. */
export function partIndexAt(x: number, y: number, count: number, canvas: OutputCanvas): number {
  const isWide = isWideCanvas(canvas);
  const started = splitParts(count, canvas).filter((part) => (isWide ? part.x <= x : part.y <= y)).length;
  return clamp(started - 1, 0, count - 1);
}
