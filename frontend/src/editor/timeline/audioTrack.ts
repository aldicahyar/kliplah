import { useMemo, useRef, type DragEvent } from "react";
import { formatClock } from "../../lib/subtitleEdit";
import { AUDIO_SFX_MIME, parseSfxDrag } from "../audio/audioUi";
import { musicEnd, soundKeyOf, type ClipAudio } from "../audio/clipAudio";
import type { SoundCatalog } from "../audio/soundCatalog";
import type { EditorAudioState } from "../audio/useEditorAudio";
import type { DocContext, EditAction, EditDoc } from "../doc";
import { nextOverlayId } from "../ids";
import type { Selection } from "../selection";

export const MIN_AUDIO_BLOCK_PX = 12;

export interface AudioTimelineBlock {
  lane: "audio";
  kind: "sfx" | "music";
  id: string;
  index: number;
  start: number;
  end: number;
  label: string;
  accessibleName: string;
  selection: Selection;
  row: number;
  auto?: boolean;
  soundKey: string;
}

/**
 * Packs blocks into rows using rendered pixel width (`max(minWidthPx, span * pxPerSec)`),
 * so very short SFX blocks never visually cover each other.
 */
export function packRowsPx(
  blocks: ReadonlyArray<{ start: number; end: number }>,
  pxPerSec: number,
  minWidthPx = MIN_AUDIO_BLOCK_PX,
): number[] {
  const safePx = Math.max(1, pxPerSec);
  const indexed = blocks.map((b, i) => {
    const startPx = b.start * safePx;
    const widthPx = Math.max(minWidthPx, (b.end - b.start) * safePx);
    return { startPx, endPx: startPx + widthPx, i };
  });
  indexed.sort((a, b) => a.startPx - b.startPx || a.endPx - b.endPx);
  const rowEnds: number[] = [];
  const rows = new Array<number>(blocks.length).fill(0);

  for (const item of indexed) {
    let placed = -1;
    for (let r = 0; r < rowEnds.length; r += 1) {
      if (rowEnds[r] <= item.startPx + 0.01) {
        placed = r;
        rowEnds[r] = item.endPx;
        break;
      }
    }
    if (placed === -1) {
      placed = rowEnds.length;
      rowEnds.push(item.endPx);
    }
    rows[item.i] = placed;
  }
  return rows;
}

function audioLabel(
  soundKey: string,
  fallback: string,
  sounds?: SoundCatalog,
  editorAudio?: EditorAudioState,
): string {
  const st = editorAudio?.stateOf(soundKey);
  if (st === "missing") return "Berkas tidak ditemukan";
  if (sounds?.status === "ready" && !sounds.find(soundKey)) return "Berkas tidak ditemukan";
  return sounds?.find(soundKey)?.name ?? fallback;
}

export function buildAudioBlocks(
  audio: ClipAudio,
  clipDuration: number,
  pxPerSec: number,
  sounds?: SoundCatalog,
  editorAudio?: EditorAudioState,
): { blocks: AudioTimelineBlock[]; rowCount: number } {
  const sfxRanges = audio.sfx.map((s) => {
    const key = soundKeyOf(s.source, s.sound_id);
    const dur = Math.max(0.1, sounds?.find(key)?.duration ?? 0.3);
    return { start: s.start, end: Math.min(clipDuration, s.start + dur) };
  });
  const sfxRows = packRowsPx(sfxRanges, pxPerSec, MIN_AUDIO_BLOCK_PX);
  let maxSfxRow = -1;
  const blocks: AudioTimelineBlock[] = audio.sfx.map((s, index) => {
    const soundKey = soundKeyOf(s.source, s.sound_id);
    const row = sfxRows[index] ?? 0;
    if (row > maxSfxRow) maxSfxRow = row;
    const label = audioLabel(soundKey, s.sound_id, sounds, editorAudio);
    const end = sfxRanges[index].end;
    return {
      lane: "audio",
      kind: "sfx",
      id: s.id,
      index,
      start: s.start,
      end,
      label,
      accessibleName: `Efek suara: ${label}${s.auto ? " (otomatis)" : ""}, ${formatClock(s.start)}`,
      selection: { kind: "sfx", id: s.id },
      row,
      auto: s.auto,
      soundKey,
    };
  });

  let musicRowCount = 0;
  if (audio.music) {
    const m = audio.music;
    const soundKey = soundKeyOf("music", m.asset_id);
    const musicRow = maxSfxRow + 1;
    musicRowCount = 1;
    const end = musicEnd(m, clipDuration);
    const st = editorAudio?.stateOf(soundKey);
    const name = audioLabel(soundKey, "Musik", sounds, editorAudio);
    const label =
      st === "loading"
        ? "Memuat musik..."
        : st === "error"
          ? "Gagal memuat suara"
          : name;
    blocks.push({
      lane: "audio",
      kind: "music",
      id: "music",
      index: 0,
      start: m.start,
      end,
      label,
      accessibleName: `Musik: ${label}, ${formatClock(m.start)} sampai ${formatClock(end)}`,
      selection: { kind: "music" },
      row: musicRow,
      soundKey,
    });
  }

  const rowCount = Math.max(1, maxSfxRow + 1 + musicRowCount);
  return { blocks, rowCount };
}

export function useAudioLaneData(
  audio: ClipAudio,
  clipDuration: number,
  pxPerSec: number,
  draggingId: string | null,
  sounds?: SoundCatalog,
  editorAudio?: EditorAudioState,
): { blocks: AudioTimelineBlock[]; rowCount: number } {
  const data = useMemo(
    () => buildAudioBlocks(audio, clipDuration, pxPerSec, sounds, editorAudio),
    [audio, clipDuration, pxPerSec, sounds, editorAudio],
  );
  const heldRef = useRef(1);
  const isDraggingAudio = draggingId !== null && (draggingId.startsWith("sfx-") || draggingId.startsWith("music-"));
  const rowCount = isDraggingAudio ? Math.max(heldRef.current, data.rowCount) : data.rowCount;
  heldRef.current = rowCount;
  return { blocks: data.blocks, rowCount };
}

export function audioTrackProps(
  lane: string,
  _doc: EditDoc,
  ctx: DocContext,
  leadPx: number,
  pxPerSec: number,
  locked: boolean,
  trimPending: boolean,
  dispatch: ((a: EditAction) => void) | undefined,
  onSelect: (sel: Selection) => void,
): {
  role?: string;
  "aria-label"?: string;
  onDragOver?: (e: DragEvent<HTMLElement>) => void;
  onDrop?: (e: DragEvent<HTMLElement>) => void;
} {
  if (lane !== "audio") return {};
  return {
    role: "group",
    "aria-label": "Lajur Audio",
    onDragOver: (e) => {
      if (locked || trimPending) return;
      if (!e.dataTransfer?.types?.includes(AUDIO_SFX_MIME)) return;
      e.preventDefault();
    },
    onDrop: (e) => {
      if (locked || trimPending || !dispatch) return;
      const raw = e.dataTransfer?.getData(AUDIO_SFX_MIME);
      if (!raw) return;
      const payload = parseSfxDrag(raw);
      if (!payload) return;
      e.preventDefault();
      const rect = e.currentTarget.getBoundingClientRect();
      const safePx = Math.max(1, pxPerSec);
      const tDrop = Math.max(0, Math.min(ctx.duration, (e.clientX - rect.left - leadPx) / safePx));
      const id = nextOverlayId();
      dispatch({
        type: "addSfx",
        id,
        source: payload.source,
        soundId: payload.soundId,
        t: tDrop,
      });
      onSelect({ kind: "sfx", id });
    },
  };
}
