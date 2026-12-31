import { describe, expect, it } from "vitest";
import { DEFAULT_AUDIO, type ClipAudio } from "../editor/audio/clipAudio";
import { dragAudio } from "../editor/audio/audioDrag";
import type { DocContext, EditDoc } from "../editor/doc";
import { dragToAction } from "../editor/timelineDrag";

function makeDoc(audio: ClipAudio): EditDoc {
  return {
    aspect: "9:16",
    source_label_on: false,
    source_credit_on: false,
    cover: null,
    bumpers: null,
    pieces: [{ project_id: "p1", start: 0, end: 20 }],
    hook_text: "",
    hook_marks: [],
    subtitles: [],
    overlays: [],
    layout_segments: [{ piece_index: 0, user_override: false, start: 0, end: 20, layout: "fit_blur", params: {} }],
    effects: [],
    audio,
    style: {},
  };
}

const CTX: DocContext = { duration: 20, language: "id", boundaries: [], hasFacecam: false, autoLayout: null };

describe("dragAudio", () => {
  it("rounds sfx move to 0.1 without magnet and magnet wins over 0.1 grid", () => {
    const doc = makeDoc({
      ...DEFAULT_AUDIO,
      sfx: [{ id: "s1", source: "builtin", sound_id: "pop", start: 2.0, volume: 100, auto: false }],
    });

    const free = dragAudio(
      { lane: "audio", kind: "move", blockKind: "sfx", id: "s1" },
      1.24,
      doc,
      CTX,
      { points: [], pxPerSec: 40, enabled: false },
    );
    expect(free?.action).toEqual({ type: "updateSfx", id: "s1", patch: { start: 3.2 } });

    const snapped = dragAudio(
      { lane: "audio", kind: "move", blockKind: "sfx", id: "s1" },
      1.24,
      doc,
      CTX,
      { points: [3.33], pxPerSec: 40, enabled: true },
    );
    expect(snapped?.snappedTo).toBe(3.33);
    expect(snapped?.action).toEqual({ type: "updateSfx", id: "s1", patch: { start: 3.33 } });
  });

  it("trimming music start moves offset with it and stops at song second 0 and songDuration - 1", () => {
    const doc = makeDoc({
      ...DEFAULT_AUDIO,
      music: { asset_id: "m1", start: 0, end: 15, offset: 3, fade_in: 0.5, fade_out: 1.5, auto_level: false },
    });

    const right = dragToAction(
      { lane: "audio", kind: "start", blockKind: "music", id: "music", songDuration: 10 },
      2,
      doc,
      CTX,
      { points: [], pxPerSec: 40, enabled: false },
    );
    expect(right?.action).toEqual({ type: "updateMusic", patch: { start: 2, offset: 5 } });

    const pastMax = dragAudio(
      { lane: "audio", kind: "start", blockKind: "music", id: "music", songDuration: 10 },
      8,
      doc,
      CTX,
      { points: [], pxPerSec: 40, enabled: false },
    );
    expect(pastMax?.action).toEqual({ type: "updateMusic", patch: { start: 6, offset: 9 } });

    const docFrom4 = makeDoc({
      ...DEFAULT_AUDIO,
      music: { asset_id: "m1", start: 4, end: 15, offset: 1, fade_in: 0.5, fade_out: 1.5, auto_level: false },
    });
    const leftStop = dragAudio(
      { lane: "audio", kind: "start", blockKind: "music", id: "music", songDuration: 10 },
      -3,
      docFrom4,
      CTX,
      { points: [], pxPerSec: 40, enabled: false },
    );
    expect(leftStop?.action).toEqual({ type: "updateMusic", patch: { start: 3, offset: 0 } });
  });

  it("music end at clip end becomes null and unknown songDuration disables start drag", () => {
    const doc = makeDoc({
      ...DEFAULT_AUDIO,
      music: { asset_id: "m1", start: 2, end: 18, offset: 0, fade_in: 0.5, fade_out: 1.5, auto_level: false },
    });
    const toEnd = dragAudio(
      { lane: "audio", kind: "end", blockKind: "music", id: "music", songDuration: 10 },
      2.5,
      doc,
      CTX,
      { points: [], pxPerSec: 40, enabled: false },
    );
    expect(toEnd?.action).toEqual({ type: "updateMusic", patch: { end: null } });

    const unknownDur = dragAudio(
      { lane: "audio", kind: "start", blockKind: "music", id: "music", songDuration: null },
      2,
      doc,
      CTX,
      { points: [], pxPerSec: 40, enabled: false },
    );
    expect(unknownDur).toBeNull();
  });
});
