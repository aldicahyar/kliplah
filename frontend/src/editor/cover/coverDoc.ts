import table from "../../../../shared/cover.json";
import type { ClipPiece } from "../../api/clips";
import type { components } from "../../api/schema";

export type ClassicCoverSpec = components["schemas"]["ClassicCoverSpec"];
export type CardCoverSpec = components["schemas"]["CardCoverSpec"];
export type CoverSpec = ClassicCoverSpec | CardCoverSpec;
export type CoverBase = ClassicCoverSpec["base"];
export type CoverLayout = ClassicCoverSpec["layout"];
export type CoverFont = ClassicCoverSpec["font_family"];
export type CoverState = components["schemas"]["ClipWithStyleOut"]["cover_state"];
/** Where the picture sits in the cover; what is left out stays as it was. */
export type CoverFraming = Partial<Pick<CoverBase, "x" | "focus_y" | "zoom" | "crop">>;

export type FrameMoment = Pick<Extract<CoverBase, { kind: "frame" }>, "project_id" | "source_t">;

export type CardCoverAction =
  | { type: "patchCardCover"; patch: Partial<Omit<CardCoverSpec, "kind">> }
  | { type: "patchCardCoverPicture"; index: number; patch: CoverFraming }
  | { type: "setCardCoverPicture"; index: number; base: CoverBase };

export type CoverAction =
  | { type: "setCover"; cover: CoverSpec | null }
  | { type: "setCoverBase"; base: CoverBase }
  | { type: "patchCover"; patch: Partial<ClassicCoverSpec> }
  | { type: "patchCoverBase"; patch: CoverFraming }
  | CardCoverAction;

const EPS_S = 0.0005; // Same as _EPS in backend/app/domain/cover.py.

const LAYOUTS: readonly CoverLayout[] = ["bawah", "atas", "bawah_kecil_atas"];
const FONTS: readonly CoverFont[] = [
  "Anton", "Bebas Neue", "Montserrat ExtraBold", "Poppins Black", "Archivo Black", "Rubik Bold",
];

/** The entry of `known` called `value`; the shared table must not name something the API does not accept. */
function known<T extends string>(names: readonly T[], value: string): T {
  const name = names.find((item) => item === value);
  if (name === undefined) throw new Error(`'${value}' di shared/cover.json tidak dikenal.`);
  return name;
}

export const COVER_TABLE = {
  fonts: table.fonts.map((font) => known(FONTS, font)),
  layouts: table.layouts.map(({ id, label }) => ({ id: known(LAYOUTS, id), label })),
  limits: table.limits,
  defaults: {
    ...table.defaults,
    layout: known(LAYOUTS, table.defaults.layout),
    font_family: known(FONTS, table.defaults.font_family),
  },
};

/** Where a frame of the source shows in the clip, in seconds; null when that moment was trimmed away. */
export function frameTime(frame: FrameMoment, pieces: readonly ClipPiece[]): number | null {
  let pieceStart = 0;
  let onLaterCut: number | null = null;
  for (const piece of pieces) {
    const held =
      piece.project_id === frame.project_id &&
      piece.start - EPS_S <= frame.source_t &&
      frame.source_t <= piece.end + EPS_S;
    const time = pieceStart + frame.source_t - piece.start;
    if (held && frame.source_t < piece.end - EPS_S) return time;
    if (held) onLaterCut ??= time;
    pieceStart += piece.end - piece.start;
  }
  return onLaterCut;
}

/** Defined here (re-exported by coverCard.ts) to keep coverCard -> bumperDoc -> coverDoc acyclic. */
export function isCardCover(cover: CoverSpec | null): cover is CardCoverSpec {
  return cover !== null && "kind" in cover && cover.kind === "kartu";
}

/** Same rule as cover_state in the backend: every frame needs its moment to be in the clip. */
export function coverState(cover: CoverSpec | null, pieces: readonly ClipPiece[]): CoverState {
  if (cover === null) return "none";
  if (isCardCover(cover)) {
    return cover.pictures.every((base) => base.kind === "asset" || frameTime(base, pieces) !== null)
      ? "ok"
      : "needs_frame";
  }
  return cover.base.kind === "asset" || frameTime(cover.base, pieces) !== null ? "ok" : "needs_frame";
}

/** The cover with another picture; without a cover it is a new one with the default look. */
export function withBase(cover: ClassicCoverSpec | null, base: CoverBase): ClassicCoverSpec {
  return { ...COVER_TABLE.defaults, ...cover, base };
}

export function coverWords(text: string): string[] {
  return text.split(/\s+/).filter(Boolean);
}

function followAccent(accent: number, before: string[], after: string[]): number | null {
  const onlyItChanged = before.length === after.length && after.every((word, i) => i === accent || word === before[i]);
  if (onlyItChanged) return accent;
  const word = before[accent]?.toLowerCase();
  const places = after.flatMap((item, index) => (item.toLowerCase() === word ? [index] : []));
  if (places.length === 0) return null;
  const grew = after.length > before.length; // equally near: words put in front push the accented one back
  return places.reduce((best, place) => {
    const farther = Math.abs(place - accent) - Math.abs(best - accent);
    return farther < 0 || (farther === 0 && grew) ? place : best;
  });
}

/** Place of the accented word after the text changed; null when that word is gone. */
export function followedAccent(before: string, accent: number | null, after: string): number | null {
  return accent === null ? null : followAccent(accent, coverWords(before), coverWords(after));
}

/** The cover with other words; the accent stays on the word it was given to, or goes away with it. */
export function withText(cover: ClassicCoverSpec, text: string): ClassicCoverSpec {
  const accent = cover.accent_word ?? null;
  if (accent === null) return { ...cover, text };
  return { ...cover, text, accent_word: followedAccent(cover.text, accent, text) };
}

/** Applies a patch or picture update to a card cover; out-of-range indices are ignored. */
export function applyCardCoverAction(cover: CardCoverSpec, action: CardCoverAction): CardCoverSpec {
  if (action.type === "patchCardCover") {
    const accent = cover.accent_word ?? null;
    if (action.patch.text === undefined || accent === null) return { ...cover, ...action.patch };
    return { ...cover, accent_word: followedAccent(cover.text, accent, action.patch.text), ...action.patch };
  }
  if (!Number.isInteger(action.index) || action.index < 0 || action.index >= cover.pictures.length) {
    return cover;
  }
  const update =
    action.type === "setCardCoverPicture"
      ? () => action.base
      : (base: CoverBase) => ({ ...base, ...action.patch });
  return {
    ...cover,
    pictures: cover.pictures.map((base, i) => (i === action.index ? update(base) : base)),
  };
}

export function applyCoverAction(cover: CoverSpec | null, action: CoverAction): CoverSpec | null {
  if (action.type === "setCover") return action.cover;
  if (
    action.type === "patchCardCover" ||
    action.type === "patchCardCoverPicture" ||
    action.type === "setCardCoverPicture"
  ) {
    return isCardCover(cover) ? applyCardCoverAction(cover, action) : cover;
  }
  if (isCardCover(cover)) return cover;
  if (action.type === "setCoverBase") return withBase(cover, action.base);
  if (cover === null) return null;
  if (action.type === "patchCoverBase") return { ...cover, base: { ...cover.base, ...action.patch } };
  const { text, ...look } = action.patch;
  return { ...(text === undefined ? cover : withText(cover, text)), ...look };
}
