import type { ClipPiece } from "../api/clips";
import type { BumperPreview } from "../api/bumper";
import { DEFAULT_AUDIO } from "../editor/audio/clipAudio";
import type { CardBumper, TeaserBumper, VideoBumper } from "../editor/bumper/bumperDoc";
import type { EditDoc } from "../editor/doc";

export const PIECES: ClipPiece[] = [{ project_id: "p1", start: 10, end: 40 }];
export const FRAME = { kind: "frame", project_id: "p1", source_t: 12, face: null, x: null, focus_y: null, zoom: 1 } as const;

export const CARD: CardBumper = {
  kind: "kartu", duration: 2, transition: "fade", preset: "foto_penuh", pictures: [FRAME], text: "Halo dok",
  small_text: "", font_family: null, color: null, accent_color: null, accent_word: null, show_logo: false, sound: null,
};
export const VIDEO: VideoBumper = {
  kind: "video", duration: 2, transition: "fade", asset_id: "v1", trim_start: 0, volume: 0, x: 0.5, focus_y: 0.5,
};
export const TEASER: TeaserBumper = {
  kind: "cuplikan", duration: 2, transition: "fade", project_id: "p1", source_t: 15,
};
export const PREVIEW: BumperPreview = {
  url: "/api/clips/c1/bumpers/preview/0123456789abcdef", duration: 2, text_covers_face: false,
  pictures: [{ x: 0.4, focus_y: 0.7, can_move_x: true, can_move_y: false }],
};

export function bumperDocument(changes: Partial<EditDoc> = {}): EditDoc {
  return {
    aspect: "9:16", pieces: PIECES, hook_text: "", hook_marks: [], subtitles: [], overlays: [], layout_segments: [], effects: [],
    audio: DEFAULT_AUDIO, source_label_on: false, source_credit_on: false, cover: null, bumpers: null, style: {},
    ...changes,
  };
}
