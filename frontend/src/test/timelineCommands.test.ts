import { describe, expect, it } from "vitest";
import { DEFAULT_AUDIO } from "../editor/audio/clipAudio";
import type { DocContext, EditDoc } from "../editor/doc";
import {
  duplicateCommand,
  splitCommand,
  trimEdgeCommand,
} from "../editor/timelineCommands";

function makeDoc(): EditDoc {
  return {
    aspect: "9:16",
    pieces: [
      { project_id: "p1", start: 10, end: 20 },
      { project_id: "p1", start: 30, end: 40 },
    ],
    hook_text: "Judul hook",
    hook_marks: [],
    subtitles: [
      {
        id: 1,
        start: 1.0,
        end: 4.0,
        text: "Halo dunia ini",
        words: [
          { w: "Halo", start: 1.0, end: 1.8 },
          { w: "dunia", start: 1.9, end: 2.8 },
          { w: "ini", start: 2.9, end: 4.0 },
        ],
      },
      { id: 2, start: 5.0, end: 8.0, text: "Baris kedua" },
    ],
    overlays: [
      {
        id: "lbl-1",
        type: "label",
        start: 2.0,
        end: 6.0,
        x: 0.5,
        y: 0.35,
        rotation: 0,
        text: "Label",
        style: {},
      },
    ],
    effects: [],
    audio: DEFAULT_AUDIO,
    source_label_on: false,
    source_credit_on: false,
    cover: null,
    bumpers: null,
    layout_segments: [
      { start: 0, end: 5, layout: "fit_blur", params: { y: 0, scale: 1 }, piece_index: 0, user_override: true },
      { start: 5, end: 10, layout: "face_crop", params: { x: 0.5, zoom: 1 }, piece_index: 0, user_override: true },
      { start: 10, end: 20, layout: "fit_blur", params: { y: 0, scale: 1 }, piece_index: 1, user_override: true },
    ],
    style: {
      hook: { enabled: true, duration: 3 },
      logo: { enabled: true, asset_id: "logo-1" },
    },
  };
}

const ctx: DocContext = {
  duration: 20,
  language: "id",
  boundaries: [10],
  hasFacecam: false,
  autoLayout: null,
};

describe("editor/timelineCommands", () => {
  it("splitCommand handles overlay, line, part/null, and returns null for hook/logo/video or too-short sides", () => {
    const doc = makeDoc();

    expect(splitCommand({ kind: "overlay", id: "lbl-1" }, doc, ctx, 4, "lbl-2")).toEqual({
      type: "splitOverlayAt",
      id: "lbl-1",
      t: 4,
      newId: "lbl-2",
    });
    // Too short side (< 0.2s)
    expect(splitCommand({ kind: "overlay", id: "lbl-1" }, doc, ctx, 2.1, "lbl-2")).toBeNull();

    expect(splitCommand({ kind: "line", id: 1 }, doc, ctx, 2.0)).toEqual({
      type: "splitLineAt",
      id: 1,
      t: 2.0,
    });

    expect(splitCommand({ kind: "part", index: 0 }, doc, ctx, 2.5)).toEqual({
      type: "splitPartAt",
      t: 2.5,
    });
    expect(splitCommand(null, doc, ctx, 2.5)).toEqual({
      type: "splitPartAt",
      t: 2.5,
    });
    // Too close to boundary (0.2s < 0.5s)
    expect(splitCommand(null, doc, ctx, 0.2)).toBeNull();

    expect(splitCommand({ kind: "hook" }, doc, ctx, 1.5)).toBeNull();
    expect(splitCommand({ kind: "logo" }, doc, ctx, 1.5)).toBeNull();
    expect(splitCommand({ kind: "video" }, doc, ctx, 1.5)).toBeNull();
  });

  it("trimEdgeCommand handles overlay, line, hook (W only), part, and video Q/W", () => {
    const doc = makeDoc();

    expect(trimEdgeCommand("start", { kind: "overlay", id: "lbl-1" }, doc, ctx, 3, "p1")).toEqual({
      action: { type: "updateOverlay", id: "lbl-1", patch: { start: 3 } },
    });
    expect(trimEdgeCommand("end", { kind: "line", id: 1 }, doc, ctx, 3.5, "p1")).toEqual({
      action: { type: "updateLine", id: 1, end: 3.5 },
    });

    expect(trimEdgeCommand("start", { kind: "hook" }, doc, ctx, 1, "p1")).toBeNull();
    expect(trimEdgeCommand("end", { kind: "hook" }, doc, ctx, 4.5, "p1")).toEqual({
      action: { type: "setStyle", path: ["hook", "duration"], value: 4.5 },
    });

    expect(trimEdgeCommand("end", { kind: "part", index: 0 }, doc, ctx, 6, "p1")).toEqual({
      action: { type: "moveBoundary", index: 0, t: 6 },
    });

    // Video Q in first piece (t=2 -> piece 0 start 10+2=12)
    expect(trimEdgeCommand("start", { kind: "video" }, doc, ctx, 2, "p1")).toEqual({
      pieces: [
        { project_id: "p1", start: 12, end: 20 },
        { project_id: "p1", start: 30, end: 40 },
      ],
    });
    // Video Q outside first piece (t=12) -> null
    expect(trimEdgeCommand("start", { kind: "video" }, doc, ctx, 12, "p1")).toBeNull();
    // Video Q leaving < 1s -> null
    expect(trimEdgeCommand("start", { kind: "video" }, doc, ctx, 9.5, "p1")).toBeNull();

    // Video W in last piece (t=16 -> piece 1 end 30 + (16-10) = 36)
    expect(trimEdgeCommand("end", { kind: "video" }, doc, ctx, 16, "p1")).toEqual({
      pieces: [
        { project_id: "p1", start: 10, end: 20 },
        { project_id: "p1", start: 30, end: 36 },
      ],
    });
    // Video W outside last piece (t=4) -> null
    expect(trimEdgeCommand("end", { kind: "video" }, doc, ctx, 4, "p1")).toBeNull();
  });

  it("duplicateCommand places copy after original when it fits, or at same start when it does not", () => {
    const doc = makeDoc();
    // lbl-1 is [2, 6] (len 4), duration 20 -> fits at 6
    expect(duplicateCommand({ kind: "overlay", id: "lbl-1" }, doc, ctx, "lbl-copy")).toEqual({
      type: "duplicateOverlay",
      id: "lbl-1",
      newId: "lbl-copy",
      start: 6,
    });

    // Near end [17, 20] (len 3) -> does not fit after 20 -> start = 17
    const endDoc = {
      ...doc,
      overlays: [{ ...doc.overlays[0], start: 17, end: 20 }],
    };
    expect(duplicateCommand({ kind: "overlay", id: "lbl-1" }, endDoc, ctx, "lbl-copy")).toEqual({
      type: "duplicateOverlay",
      id: "lbl-1",
      newId: "lbl-copy",
      start: 17,
    });

    expect(duplicateCommand({ kind: "line", id: 1 }, doc, ctx, "x")).toBeNull();
  });

  it("duplicateCommand and splitCommand return null when sticker/shape cap is reached", () => {
    const base = makeDoc();
    const stickers = Array.from({ length: 19 }, (_, i) => ({
      id: `e-${i}`,
      type: "emoji" as const,
      start: 0,
      end: 4,
      x: 0.5,
      y: 0.5,
      rotation: 0,
      emoji: "🔥",
      style: {},
    }));
    const stDoc: EditDoc = {
      ...base,
      overlays: [
        ...stickers,
        {
          id: "st-20",
          type: "sticker" as const,
          start: 1,
          end: 5,
          x: 0.5,
          y: 0.5,
          rotation: 0,
          source: { kind: "emoji", emoji: "😂" },
          style: { size: 160, opacity: 1 },
        } as EditDoc["overlays"][number],
      ],
    };
    expect(duplicateCommand({ kind: "overlay", id: "st-20" }, stDoc, ctx, "copy")).toBeNull();
    expect(splitCommand({ kind: "overlay", id: "st-20" }, stDoc, ctx, 3, "right")).toBeNull();
  });
});
