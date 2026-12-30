import table from "../../../../shared/bumper.json";
import type { ClipPiece } from "../../api/clips";
import type { components } from "../../api/schema";
import type { SourceLabelTiming } from "../sourceLabel";
import { formatSeconds } from "../audio/audioUi";
import { followedAccent, frameTime, type CoverBase, type CoverFraming, type FrameMoment } from "../cover/coverDoc";

export type Bumpers = components["schemas"]["Bumpers"];
export type CardBumper = components["schemas"]["CardBumper"];
export type VideoBumper = components["schemas"]["VideoBumper"];
export type TeaserBumper = components["schemas"]["TeaserBumper"];
export type BumperSpec = CardBumper | VideoBumper | TeaserBumper;
export type BumperKind = BumperSpec["kind"];
export type BumperPosition = "intro" | "outro";
export type PresetId = CardBumper["preset"];
export type CardFont = NonNullable<CardBumper["font_family"]>;

type Patch<Spec extends BumperSpec> = Pick<Spec, "kind"> & Partial<Omit<Spec, "kind">>;
/** Says which kind it is for, so a late change never lands in a bumper that has become something else. */
export type BumperPatch = Patch<CardBumper> | Patch<VideoBumper> | Patch<TeaserBumper>;

export type BumperAction =
  | { type: "setBumper"; position: BumperPosition; bumper: BumperSpec | null }
  | { type: "patchBumper"; position: BumperPosition; patch: BumperPatch }
  | { type: "patchBumperPicture"; position: BumperPosition; index: number; patch: CoverFraming }
  | { type: "setBumperPicture"; position: BumperPosition; index: number; base: CoverBase };

export interface BumperPreset {
  id: PresetId;
  label: string;
  positions: readonly string[];
  pictures: number;
  needs_person: boolean;
  font_family: string;
  color: string;
  accent_color: string;
}

const EPS_S = 0.0005; // Same as in backend/app/domain/cover.py.

const PRESET_IDS: readonly PresetId[] = [
  "foto_penuh", "zoom_wajah", "stiker_orang", "teks_belakang", "belah_dua", "tiga_momen", "polaroid", "lingkar_sorot",
  "dua_warna", "majalah", "kutipan", "kotak_pesan", "tonton_lengkap", "part_dua", "kumpulan_momen", "polos_warna",
  "polos_buram",
];

/** The fonts of shared/fonts.json that a user can pick; the others only fill in for missing letters. */
export const CARD_FONTS: readonly CardFont[] = [
  "Montserrat ExtraBold", "Poppins Black", "Anton", "Bebas Neue", "Archivo Black", "Rubik Bold", "Bangers", "Lilita One",
  "DM Serif Display Italic", "Caveat Brush",
];

function presetId(value: string): PresetId {
  const id = PRESET_IDS.find((item) => item === value);
  if (id === undefined) throw new Error(`Preset '${value}' di shared/bumper.json tidak dikenal.`);
  return id;
}

export const BUMPER_TABLE = {
  presets: table.presets.map((preset): BumperPreset => ({ ...preset, id: presetId(preset.id) })),
  limits: table.limits,
  defaults: table.defaults,
};

export function presetsFor(position: BumperPosition): BumperPreset[] {
  return BUMPER_TABLE.presets.filter((preset) => preset.positions.includes(position));
}

export function presetOf(card: CardBumper): BumperPreset {
  const preset = BUMPER_TABLE.presets.find((item) => item.id === card.preset);
  if (preset === undefined) throw new Error(`Preset '${card.preset}' tidak ada di shared/bumper.json.`);
  return preset;
}

/** A teaser shows what is still to come, so it only fits in front of the clip. */
export function isBumperAt(bumper: BumperSpec, position: BumperPosition): boolean {
  return position === "intro" || bumper.kind !== "cuplikan";
}

function withPosition(bumpers: Bumpers | null, position: BumperPosition, bumper: BumperSpec | null): Bumpers | null {
  const next = { intro: bumpers?.intro ?? null, outro: bumpers?.outro ?? null, [position]: bumper };
  return next.intro === null && next.outro === null ? null : next;
}

function patched(bumper: BumperSpec, patch: BumperPatch): BumperSpec {
  if (bumper.kind === "video" && patch.kind === "video") return { ...bumper, ...patch };
  if (bumper.kind === "cuplikan" && patch.kind === "cuplikan") return { ...bumper, ...patch };
  if (bumper.kind !== "kartu" || patch.kind !== "kartu") return bumper;
  if (patch.text === undefined) return { ...bumper, ...patch };
  const accent = followedAccent(bumper.text, bumper.accent_word ?? null, patch.text);
  return { ...bumper, accent_word: accent, ...patch };
}

function withPicture(bumper: BumperSpec, index: number, change: (base: CoverBase) => CoverBase): BumperSpec {
  if (bumper.kind !== "kartu" || index >= bumper.pictures.length) return bumper;
  return { ...bumper, pictures: bumper.pictures.map((base, i) => (i === index ? change(base) : base)) };
}

function changed(bumper: BumperSpec, action: Exclude<BumperAction, { type: "setBumper" }>): BumperSpec {
  if (action.type === "patchBumper") return patched(bumper, action.patch);
  if (action.type === "setBumperPicture") return withPicture(bumper, action.index, () => action.base);
  return withPicture(bumper, action.index, (base) => ({ ...base, ...action.patch }));
}

/** The same object when the action does not fit what is there. */
export function applyBumperAction(bumpers: Bumpers | null, action: BumperAction): Bumpers | null {
  if (action.type === "setBumper") {
    if (action.bumper !== null && !isBumperAt(action.bumper, action.position)) return bumpers;
    return withPosition(bumpers, action.position, action.bumper);
  }
  const bumper = bumpers?.[action.position] ?? null;
  if (bumper === null) return bumpers;
  const next = changed(bumper, action);
  return next === bumper ? bumpers : withPosition(bumpers, action.position, next);
}

export function clipLength(pieces: readonly ClipPiece[]): number {
  return pieces.reduce((sum, piece) => sum + piece.end - piece.start, 0);
}

/** Whole tenths that fit in `length`, because a bumper lasts a number of tenths. */
/** As the server saves it, which tidies the texts of a card. */
export function tidiedBumper(bumper: BumperSpec | null): BumperSpec | null {
  if (bumper?.kind !== "kartu") return bumper;
  const tidy = (text: string) => text.normalize("NFC").replace(/\s+/g, " ").trim();
  return { ...bumper, text: tidy(bumper.text), small_text: tidy(bumper.small_text) };
}

export function wholeTenths(length: number): number {
  return Math.floor(length * 10 + EPS_S) / 10;
}

/** The moment of the source that shows at second `at` of the clip; null outside the clip. */
export function momentAt(at: number, pieces: readonly ClipPiece[]): FrameMoment | null {
  let pieceStart = 0;
  for (const piece of pieces) {
    const length = piece.end - piece.start;
    if (at >= pieceStart && at < pieceStart + length) {
      return { project_id: piece.project_id, source_t: Math.round((piece.start + at - pieceStart) * 1000) / 1000 };
    }
    pieceStart += length;
  }
  return null;
}

/** Second of the clip where the teaser starts, like teaser_start in the backend; null when it cannot be shown. */
export function teaserStart(teaser: TeaserBumper, pieces: readonly ClipPiece[]): number | null {
  const at = frameTime(teaser, pieces);
  const latest = clipLength(pieces) - teaser.duration;
  if (at === null || latest < -EPS_S) return null;
  return Math.max(0, Math.min(at, latest));
}

export function hasCardOutro(bumpers: Bumpers | null): boolean {
  return bumpers?.outro?.kind === "kartu";
}

/** The source label has moved out of the clip, onto the outro card. */
export function isLabelOnOutroCard(timing: SourceLabelTiming, bumpers: Bumpers | null): boolean {
  return timing === "outro" && hasCardOutro(bumpers);
}

/** Seconds that the intro and outro add to the clip. */
export function bumperLength(bumpers: Bumpers | null | undefined): number {
  return (bumpers?.intro?.duration ?? 0) + (bumpers?.outro?.duration ?? 0);
}

/** How long the finished video gets, spelled out; null without bumpers. */
export function totalSummary(clipS: number, bumpers: Bumpers | null): { text: string; warn: boolean } | null {
  const { intro, outro } = { intro: bumpers?.intro ?? null, outro: bumpers?.outro ?? null };
  if (intro === null && outro === null) return null;
  const total = clipS + bumperLength(bumpers);
  const clipPart = intro ? `Intro ${formatSeconds(intro.duration)} + klip ${formatSeconds(clipS)}` : `Klip ${formatSeconds(clipS)}`;
  const outroPart = outro ? ` + outro ${formatSeconds(outro.duration)}` : "";
  const limit = BUMPER_TABLE.limits.warn_total_s;
  return { text: `${clipPart}${outroPart} = ${formatSeconds(total)}`, warn: total > limit && clipS <= limit };
}

/** Shown wherever the label was promised to an outro card that is not there. */
export const LABEL_WITHOUT_CARD = "Belum ada kartu outro, jadi label tampil di akhir klip.";
