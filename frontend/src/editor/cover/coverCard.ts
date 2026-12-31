import { BUMPER_TABLE, type CardBumper, type PresetId } from "../bumper/bumperDoc";
import { applyCardCoverAction, isCardCover, type CardCoverSpec } from "./coverDoc";

type CardCoverPreset = CardCoverSpec["preset"];
type CardTransition = CardBumper["transition"];

const CARD_COVER_PRESETS: readonly CardCoverPreset[] = [
  "foto_penuh", "zoom_wajah", "stiker_orang", "teks_belakang", "belah_dua", "tiga_momen", "polaroid", "lingkar_sorot",
  "dua_warna", "majalah", "kutipan", "kotak_pesan", "polos_warna", "polos_buram",
];

const CARD_TRANSITIONS: readonly CardTransition[] = ["fade", "potong"];

export { applyCardCoverAction, isCardCover };

/** Whether a bumper preset may be used as a card cover (intro presets only). */
export function isCardCoverPresetAllowed(preset: PresetId): boolean {
  const entry = BUMPER_TABLE.presets.find((item) => item.id === preset);
  return entry !== undefined && entry.positions.includes("intro");
}

function cardCoverPreset(preset: PresetId): CardCoverPreset {
  if (!isCardCoverPresetAllowed(preset)) {
    throw new Error(`Preset '${preset}' tidak bisa dipakai sebagai sampul kartu.`);
  }
  const allowed = CARD_COVER_PRESETS.find((item) => item === preset);
  if (allowed === undefined) {
    throw new Error(`Preset '${preset}' tidak dikenal sebagai sampul kartu.`);
  }
  return allowed;
}

function cardTransition(value: string): CardTransition {
  const transition = CARD_TRANSITIONS.find((item) => item === value);
  if (transition === undefined) {
    throw new Error(`Transisi '${value}' di shared/bumper.json tidak dikenal.`);
  }
  return transition;
}

/** Converts an intro card bumper into a card cover, dropping timing/transition/sound. */
export function cardBumperToCover(card: CardBumper, firstFrame: boolean): CardCoverSpec {
  return {
    kind: "kartu",
    preset: cardCoverPreset(card.preset),
    pictures: [...card.pictures],
    text: card.text,
    small_text: card.small_text,
    font_family: card.font_family ?? null,
    color: card.color ?? null,
    accent_color: card.accent_color ?? null,
    accent_word: card.accent_word ?? null,
    show_logo: card.show_logo,
    first_frame: firstFrame,
  };
}

/** Converts a card cover back into a card bumper so bumper preview/helpers can reuse it. */
export function cardCoverToBumper(cover: CardCoverSpec): CardBumper {
  return {
    kind: "kartu",
    preset: cover.preset,
    pictures: [...cover.pictures],
    text: cover.text,
    small_text: cover.small_text,
    font_family: cover.font_family ?? null,
    color: cover.color ?? null,
    accent_color: cover.accent_color ?? null,
    accent_word: cover.accent_word ?? null,
    show_logo: cover.show_logo,
    duration: BUMPER_TABLE.defaults.duration.intro,
    transition: cardTransition(BUMPER_TABLE.defaults.transition),
    sound: null,
  };
}
