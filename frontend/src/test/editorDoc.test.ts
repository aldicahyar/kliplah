import { describe, expect, it } from "vitest";
import type { ClipWithStyleOut } from "../api/clips";
import { CANVASES } from "../editor/canvas";
import {
  diffDocToPatch,
  docFromClip,
  isSnapshotPatch,
  reduceDoc,
  type DocContext,
  type EditDoc,
  type TextPreset,
} from "../editor/doc";
import { NO_COVER, NO_SOURCE_LABEL, soloGroup } from "./clipFixtures";

function makeClip(overrides: Partial<ClipWithStyleOut> = {}): ClipWithStyleOut {
  return {
    id: "clip-1",
    project_id: "proj-1",
    kind: "short",
    aspect: "9:16",
    origin: "auto",
    rank: 1,
    score: 90,
    llm_score: 90,
    heatmap_bonus: 0,
    signal_bonus: 0,
    category: "insight",
    reason: "Bagus",
    pieces: [{ project_id: "proj-1", start: 10, end: 30 }],
    layout_segments: [
      {
        start: 0,
        end: 20,
        layout: "fit_blur",
        params: { y: 0, scale: 1 },
        piece_index: 0,
        user_override: true,
      },
    ],
    auto_layout_segments: null,
    style_override: {},
    style: null,
    overlays: [],
    hook_text: "Judul awal",
    hook_options: ["Judul awal"],
    subtitles: [
      {
        id: 1,
        start: 0.5,
        end: 3.0,
        text: "Halo dunia ini tes",
        words: [
          { w: "Halo", start: 0.5, end: 1.0 },
          { w: "dunia", start: 1.1, end: 1.6 },
          { w: "ini", start: 1.7, end: 2.2 },
          { w: "tes", start: 2.3, end: 3.0 },
        ],
      },
      {
        id: 2,
        start: 4.0,
        end: 7.0,
        text: "Dunia itu luas sekali",
        words: [
          { w: "Dunia", start: 4.0, end: 4.6 },
          { w: "itu", start: 4.7, end: 5.2 },
          { w: "luas", start: 5.3, end: 6.0 },
          { w: "sekali", start: 6.1, end: 7.0 },
        ],
      },
    ],
    captions: {},
    status: "ready",
    needs_rerender: false,
    output_path: null,
    materials_status: "ready",
    created_at: "2026-12-01T00:00:00Z",
    updated_at: "2026-12-01T00:00:00Z",
    effective_style: {
      font: { family: "Poppins" },
      hook: {
        enabled: true,
        size: 64,
        color: "#FFFFFF",
        position: { anchor: "top", offset_y: 120 },
      },
      subtitle: {
        size: 56,
        color: "#FFFFFF",
      },
    },
    materials_stale: false,
    ...NO_SOURCE_LABEL,
    ...NO_COVER,
    group: soloGroup("clip-1", "9:16", "ready"),
    ...overrides,
  };
}

const defaultCtx: DocContext = {
  duration: 20,
  language: "id",
  boundaries: [],
  hasFacecam: false,
  autoLayout: null,
};

const samplePreset: TextPreset = {
  id: "kotak-hitam",
  name: "Kotak hitam",
  style: {
    size: 44,
    color: "#FFFFFF",
    box: { enabled: true, color: "#000000", opacity: 0.75, padding: 14 },
  },
};

describe("title marks", () => {
  it("reads and saves the marked words of the title", () => {
    const marks = [{ i: 1, by: "auto" as const }];
    const base = docFromClip(makeClip({ hook_marks: marks }));
    expect(base.hook_marks).toEqual(marks);
    expect(diffDocToPatch(base, docFromClip(makeClip({ hook_marks: marks })))).toBeNull();
    expect(diffDocToPatch(base, { ...base, hook_marks: [] })).toEqual({ hook_marks: [] });
  });
});

describe("editor/doc", () => {
  it("docFromClip uses effective_style as style and preserves arrow/emoji overlays", () => {
    const clip = makeClip({
      overlays: [
        {
          id: "arr-1",
          type: "arrow",
          start: 1,
          end: 4,
          x: 0.2,
          y: 0.4,
          rotation: 45,
          style: { size: 48, color: "#FFD500" },
        },
        {
          id: "emo-1",
          type: "emoji",
          start: 2,
          end: 5,
          x: 0.8,
          y: 0.2,
          rotation: 0,
          emoji: "🔥",
          style: { size: 64 },
        },
      ],
    });
    const doc = docFromClip(clip);
    expect(doc.style).toEqual(clip.effective_style);
    expect(doc.style).not.toBe(clip.effective_style);
    expect(doc.overlays).toHaveLength(2);
    expect(doc.overlays[0]).toMatchObject({ id: "arr-1", type: "arrow", rotation: 45 });
    expect(doc.overlays[1]).toMatchObject({ id: "emo-1", type: "emoji", emoji: "🔥" });
  });

  it("reduceDoc returns same reference for invalid action", () => {
    const doc = docFromClip(makeClip());
    expect(reduceDoc(doc, { type: "updateLine", id: 1, start: 4, end: 3 }, defaultCtx)).toBe(doc);
    expect(reduceDoc(doc, { type: "updateLine", id: 1, start: 2, end: 2 }, defaultCtx)).toBe(doc);
    expect(reduceDoc(doc, { type: "splitPartAt", t: 0.2 }, defaultCtx)).toBe(doc);
    expect(reduceDoc(doc, { type: "updateOverlay", id: "missing", patch: { x: 0.3 } }, defaultCtx)).toBe(doc);
    expect(
      reduceDoc(doc, { type: "setPartLayout", index: 0, layout: "stack" as never }, defaultCtx),
    ).toBe(doc);
  });

  it("updateLine clamps and keeps lines non-overlapping", () => {
    const doc = docFromClip(makeClip());
    // Line 1 is [0.5, 3.0], Line 2 is [4.0, 7.0]
    const next = reduceDoc(doc, { type: "updateLine", id: 1, end: 5.0 }, defaultCtx);
    expect(next.subtitles[0].end).toBe(4.0);

    const next2 = reduceDoc(next, { type: "updateLine", id: 1, start: 3.95 }, defaultCtx);
    expect(next2.subtitles[0].start).toBe(3.8); // MIN_LINE_SEC = 0.2

    const next3 = reduceDoc(next2, { type: "updateLine", id: 2, end: 25 }, defaultCtx);
    expect(next3.subtitles[1].end).toBe(20);
  });

  it("splitLineAt splits at the word nearest t and splits words", () => {
    const doc = docFromClip(makeClip());
    // Words: Halo (0.5-1.0), dunia (1.1-1.6), ini (1.7-2.2), tes (2.3-3.0)
    // t = 1.75 is nearest to start of "ini" (1.7) -> left: "Halo dunia", right: "ini tes"
    const next = reduceDoc(doc, { type: "splitLineAt", id: 1, t: 1.75 }, defaultCtx);
    expect(next.subtitles).toHaveLength(3);
    expect(next.subtitles[0].text).toBe("Halo dunia");
    expect(next.subtitles[0].words).toHaveLength(2);
    expect(next.subtitles[1].text).toBe("ini tes");
    expect(next.subtitles[1].words).toHaveLength(2);
    expect(next.subtitles[0].end).toBe(1.7);
    expect(next.subtitles[1].start).toBe(1.7);
  });

  it("replaceAllText is case-insensitive on word boundaries and changes only matching lines", () => {
    const doc = docFromClip(makeClip());
    const next = reduceDoc(
      doc,
      { type: "replaceAllText", find: "dunia", replace: "bumi" },
      defaultCtx,
    );
    expect(next.subtitles[0].text).toBe("Halo bumi ini tes");
    expect(next.subtitles[1].text).toBe("bumi itu luas sekali");
    expect(next.subtitles[0].edited).toBe(true);

    // No match returns same reference
    const same = reduceDoc(
      doc,
      { type: "replaceAllText", find: "un", replace: "xx" },
      defaultCtx,
    );
    expect(same).toBe(doc);
  });

  it("addLabel uses preset style, starts at t, lasts 3s clamped to duration, x 0.5 y 0.35", () => {
    const doc = docFromClip(makeClip());
    const next = reduceDoc(doc, { type: "addLabel", t: 18.5, preset: samplePreset }, defaultCtx);
    expect(next.overlays).toHaveLength(1);
    const added = next.overlays[0];
    expect(added.type).toBe("label");
    expect(added.start).toBe(18.5);
    expect(added.end).toBe(20);
    expect(added.x).toBe(0.5);
    expect(added.y).toBe(0.35);
    expect(added.style).toEqual(samplePreset.style);
  });

  it("duplicateOverlay gives a new id and same times; splitOverlayAt gives two labels covering the same span", () => {
    const doc = reduceDoc(
      docFromClip(makeClip()),
      { type: "addLabel", t: 2, preset: samplePreset },
      defaultCtx,
    );
    const orig = doc.overlays[0];

    const dupDoc = reduceDoc(doc, { type: "duplicateOverlay", id: orig.id }, defaultCtx);
    expect(dupDoc.overlays).toHaveLength(2);
    expect(dupDoc.overlays[1].id).not.toBe(orig.id);
    expect(dupDoc.overlays[1].start).toBe(orig.start);
    expect(dupDoc.overlays[1].end).toBe(orig.end);

    const splitDoc = reduceDoc(doc, { type: "splitOverlayAt", id: orig.id, t: 3.5 }, defaultCtx);
    expect(splitDoc.overlays).toHaveLength(2);
    expect(splitDoc.overlays[0].start).toBe(2);
    expect(splitDoc.overlays[0].end).toBe(3.5);
    expect(splitDoc.overlays[1].id).not.toBe(orig.id);
    expect(splitDoc.overlays[1].start).toBe(3.5);
    expect(splitDoc.overlays[1].end).toBe(5);
  });

  it("splitPartAt and moveBoundary never cross piece boundaries; mergePart on stack does not extend stack", () => {
    const multiCtx: DocContext = {
      duration: 20,
      language: "id",
      boundaries: [10],
      hasFacecam: false,
      autoLayout: null,
    };
    const baseDoc = docFromClip(
      makeClip({
        pieces: [
          { project_id: "proj-1", start: 0, end: 10 },
          { project_id: "proj-1", start: 20, end: 30 },
        ],
        layout_segments: [
          {
            start: 0,
            end: 10,
            layout: "fit_blur",
            params: { y: 0, scale: 1 },
            piece_index: 0,
            user_override: true,
          },
          {
            start: 10,
            end: 20,
            layout: "fit_blur",
            params: { y: 0, scale: 1 },
            piece_index: 1,
            user_override: true,
          },
        ],
      }),
    );

    // Cannot split right on piece boundary
    expect(reduceDoc(baseDoc, { type: "splitPartAt", t: 10 }, multiCtx)).toBe(baseDoc);

    // Split inside first piece at t=4
    const split = reduceDoc(baseDoc, { type: "splitPartAt", t: 4 }, multiCtx);
    expect(split.layout_segments).toHaveLength(3);

    // Try moving boundary between seg 0 and seg 1 past piece boundary 10 -> clamped to <= 10 (actually right seg is [4, 10], so maxEnd = 10 - 0.5 = 9.5)
    const moved = reduceDoc(split, { type: "moveBoundary", index: 0, t: 12 }, multiCtx);
    expect(moved.layout_segments[0].end).toBeLessThanOrEqual(9.5);

    // mergePart on stack segment does not extend stack
    const stackDoc: EditDoc = {
      ...baseDoc,
      layout_segments: [
        {
          start: 0,
          end: 10,
          layout: "stack",
          params: {},
          piece_index: 0,
          user_override: false,
        },
        {
          start: 10,
          end: 20,
          layout: "fit_blur",
          params: { y: 0, scale: 1 },
          piece_index: 0,
          user_override: true,
        },
      ],
    };
    expect(reduceDoc(stackDoc, { type: "mergePart", index: 0 }, defaultCtx)).toBe(stackDoc);
  });

  it("setPartParam ignores keys the segment layout does not know", () => {
    const doc = docFromClip(makeClip());
    // fit_blur only knows y, scale
    const next = reduceDoc(
      doc,
      { type: "setPartParam", index: 0, key: "zoom", value: 2 },
      defaultCtx,
    );
    expect(next).toBe(doc);
  });

  it("setStyle hook.position.offset_y updates only that path", () => {
    const doc = docFromClip(makeClip());
    const next = reduceDoc(
      doc,
      { type: "setStyle", path: ["hook", "position", "offset_y"], value: 240 },
      defaultCtx,
    );
    const hook = next.style.hook as Record<string, unknown>;
    expect((hook.position as Record<string, unknown>).offset_y).toBe(240);
    expect((hook.position as Record<string, unknown>).anchor).toBe("top");
    expect(hook.size).toBe(64);
    expect(next.style.subtitle).toBe(doc.style.subtitle);
  });

  it("diffDocToPatch returns only changed fields, sends full style_override, and null when equal", () => {
    const base = docFromClip(makeClip());
    expect(diffDocToPatch(base, base)).toBeNull();

    const edited = reduceDoc(base, { type: "setHookText", text: "Judul baru" }, defaultCtx);
    const patch = diffDocToPatch(base, edited);
    expect(patch).toEqual({ hook_text: "Judul baru" });
    expect(isSnapshotPatch(patch!)).toBe(false);

    const styleEdited = reduceDoc(
      base,
      { type: "setStyle", path: ["subtitle", "size"], value: 60 },
      defaultCtx,
    );
    const stylePatch = diffDocToPatch(base, styleEdited);
    expect(stylePatch).toEqual({ style_override: styleEdited.style });
  });

  it("sends the title marks with a new title, also when they look like the saved ones", () => {
    const base = { ...docFromClip(makeClip()), hook_marks: [{ i: 1, by: "user" as const }] };
    const doc = { ...base, hook_text: "Ini judul yang baru" };
    expect(diffDocToPatch(base, doc)).toEqual({
      hook_text: "Ini judul yang baru",
      hook_marks: [{ i: 1, by: "user" }],
    });
  });

  it("diffDocToPatch with changed pieces includes pieces, subtitles, overlays and layout_segments", () => {
    const base = docFromClip(makeClip());
    const trimmed: EditDoc = {
      ...base,
      pieces: [{ project_id: "proj-1", start: 11, end: 29 }],
    };
    const patch = diffDocToPatch(base, trimmed);
    expect(patch).not.toBeNull();
    expect(isSnapshotPatch(patch!)).toBe(true);
    expect(patch!.pieces).toEqual(trimmed.pieces);
    expect(patch!.subtitles).toEqual(trimmed.subtitles);
    expect(patch!.overlays).toEqual(trimmed.overlays);
    expect(patch!.layout_segments).toEqual(trimmed.layout_segments);
  });

  it("moveLine shifts line with fixed duration, shifts words, and clamps to neighbor gaps", () => {
    const doc = docFromClip(makeClip());
    // Line 1 is [0.5, 3.0] (len 2.5), Line 2 is [4.0, 7.0]
    const moved = reduceDoc(doc, { type: "moveLine", id: 1, start: 1.0 }, defaultCtx);
    expect(moved.subtitles[0].start).toBe(1.0);
    expect(moved.subtitles[0].end).toBe(3.5);
    expect(moved.subtitles[0].words?.map((w) => [w.start, w.end])).toEqual([
      [1.0, 1.5],
      [1.6, 2.1],
      [2.2, 2.7],
      [2.8, 3.5],
    ]);

    // Move +5s stops at next line start (4.0) minus length (2.5) = 1.5
    const clampedRight = reduceDoc(doc, { type: "moveLine", id: 1, start: 5.5 }, defaultCtx);
    expect(clampedRight.subtitles[0].start).toBe(1.5);
    expect(clampedRight.subtitles[0].end).toBe(4.0);

    // Move past 0 stops at 0
    const clampedLeft = reduceDoc(doc, { type: "moveLine", id: 1, start: -2 }, defaultCtx);
    expect(clampedLeft.subtitles[0].start).toBe(0);
    expect(clampedLeft.subtitles[0].end).toBe(2.5);

    // Unknown id or no-op returns same reference
    expect(reduceDoc(doc, { type: "moveLine", id: 999, start: 1 }, defaultCtx)).toBe(doc);
    expect(reduceDoc(doc, { type: "moveLine", id: 1, start: 0.5 }, defaultCtx)).toBe(doc);
  });

  it("documents updateLine {start, end} does not preserve duration on short lines", () => {
    const doc = docFromClip(
      makeClip({
        subtitles: [{ id: 1, start: 1.0, end: 1.5, text: "Pendek" }],
      }),
    );
    // Moving 0.5s line by +1s via updateLine clamps start to old end - 0.2 = 1.3, then sets end to 2.5
    const next = reduceDoc(doc, { type: "updateLine", id: 1, start: 2.0, end: 2.5 }, defaultCtx);
    expect(next.subtitles[0].start).toBe(1.3);
    expect(next.subtitles[0].end).toBe(2.5);
  });

  it("duplicateOverlay with start places copy at start with fixed duration clamped to clip end", () => {
    const doc = reduceDoc(
      docFromClip(makeClip()),
      { type: "addLabel", t: 2, preset: samplePreset, id: "lbl-orig" },
      defaultCtx,
    );
    // orig is [2, 5] (len 3), duration is 20
    const dupAt = reduceDoc(
      doc,
      { type: "duplicateOverlay", id: "lbl-orig", newId: "lbl-copy", start: 5 },
      defaultCtx,
    );
    expect(dupAt.overlays).toHaveLength(2);
    expect(dupAt.overlays[1].id).toBe("lbl-copy");
    expect(dupAt.overlays[1].start).toBe(5);
    expect(dupAt.overlays[1].end).toBe(8);

    const dupClamped = reduceDoc(
      doc,
      { type: "duplicateOverlay", id: "lbl-orig", newId: "lbl-end", start: 19 },
      defaultCtx,
    );
    expect(dupClamped.overlays[1].start).toBe(17);
    expect(dupClamped.overlays[1].end).toBe(20);
  });
});

describe("editor/doc V15b color filter actions", () => {
  const customWarm = {
    mode: "custom" as const,
    brightness: 5,
    contrast: 0,
    saturation: 10,
    temperature: 40,
  };
  const customBw = {
    mode: "custom" as const,
    brightness: 0,
    contrast: 15,
    saturation: -100,
    temperature: 0,
  };

  it("setPartColor sets and clears without touching user_override", () => {
    const base = docFromClip(
      makeClip({
        layout_segments: [
          {
            start: 0,
            end: 20,
            layout: "fit_blur",
            params: { y: 0, scale: 1 },
            piece_index: 0,
            user_override: false,
          },
        ],
      }),
    );
    const withCustom = reduceDoc(
      base,
      { type: "setPartColor", index: 0, color: customWarm },
      defaultCtx,
    );
    expect(withCustom.layout_segments[0].color).toEqual(customWarm);
    expect(withCustom.layout_segments[0].user_override).toBe(false);

    const withNone = reduceDoc(
      withCustom,
      { type: "setPartColor", index: 0, color: { mode: "none" } },
      defaultCtx,
    );
    expect(withNone.layout_segments[0].color).toEqual({ mode: "none" });
    expect(withNone.layout_segments[0].user_override).toBe(false);

    const cleared = reduceDoc(
      withNone,
      { type: "setPartColor", index: 0, color: null },
      defaultCtx,
    );
    expect("color" in cleared.layout_segments[0]).toBe(false);
    expect(cleared.layout_segments[0].user_override).toBe(false);
    expect(reduceDoc(cleared, { type: "setPartColor", index: 0, color: null }, defaultCtx)).toBe(
      cleared,
    );
  });

  it("split carries part color to both halves", () => {
    const base = docFromClip(makeClip());
    const colored = reduceDoc(
      base,
      { type: "setPartColor", index: 0, color: customWarm },
      defaultCtx,
    );
    const split = reduceDoc(colored, { type: "splitPartAt", t: 10 }, defaultCtx);
    expect(split.layout_segments).toHaveLength(2);
    expect(split.layout_segments[0].color).toEqual(customWarm);
    expect(split.layout_segments[1].color).toEqual(customWarm);
  });

  it("merge keeps first color and undo restores both", async () => {
    const { emptyHistory, pushHistory, undoHistory } = await import("../editor/history");
    let doc = docFromClip(
      makeClip({
        layout_segments: [
          {
            start: 0,
            end: 10,
            layout: "fit_blur",
            params: { y: 0, scale: 1 },
            piece_index: 0,
            user_override: true,
            color: customWarm,
          },
          {
            start: 10,
            end: 20,
            layout: "fit_blur",
            params: { y: 0, scale: 1 },
            piece_index: 0,
            user_override: true,
          },
        ],
      }),
    );
    let hist = emptyHistory();
    hist = pushHistory(hist, doc);
    doc = reduceDoc(doc, { type: "mergePart", index: 0 }, defaultCtx);
    expect(doc.layout_segments).toHaveLength(1);
    expect(doc.layout_segments[0].color).toEqual(customWarm);

    const undone = undoHistory(hist, doc);
    expect(undone).not.toBeNull();
    expect(undone!.doc.layout_segments).toHaveLength(2);
    expect(undone!.doc.layout_segments[0].color).toEqual(customWarm);
    expect("color" in undone!.doc.layout_segments[1]).toBe(false);
  });

  it("setPartLayout keeps color", () => {
    const base = docFromClip(makeClip());
    const colored = reduceDoc(
      base,
      { type: "setPartColor", index: 0, color: customBw },
      defaultCtx,
    );
    const next = reduceDoc(
      colored,
      { type: "setPartLayout", index: 0, layout: "face_crop" },
      defaultCtx,
    );
    expect(next.layout_segments[0].layout).toBe("face_crop");
    expect(next.layout_segments[0].color).toEqual(customBw);
  });

  it("wholeClipLayout drops color", () => {
    const base = docFromClip(makeClip());
    const colored = reduceDoc(
      base,
      { type: "setPartColor", index: 0, color: customWarm },
      defaultCtx,
    );
    const whole = reduceDoc(colored, { type: "wholeClipLayout", kind: "full" }, defaultCtx);
    expect(whole.layout_segments).toHaveLength(1);
    expect("color" in whole.layout_segments[0]).toBe(false);
  });

  it("restoreAutoLayout drops color", () => {
    const base = docFromClip(makeClip());
    const ctxWithDirtyAuto: DocContext = {
      ...defaultCtx,
      autoLayout: [
        {
          start: 0,
          end: 20,
          layout: "fit_blur",
          params: { y: 0, scale: 1 },
          piece_index: 0,
          user_override: false,
          color: customWarm,
        },
      ],
    };
    const restored = reduceDoc(base, { type: "restoreAutoLayout" }, ctxWithDirtyAuto);
    expect(restored.layout_segments).toHaveLength(1);
    expect("color" in restored.layout_segments[0]).toBe(false);
  });

  it("applyPartColorToClip promotes custom and resets all parts", () => {
    const base = docFromClip(
      makeClip({
        layout_segments: [
          {
            start: 0,
            end: 10,
            layout: "fit_blur",
            params: {},
            piece_index: 0,
            user_override: false,
            color: customWarm,
          },
          {
            start: 10,
            end: 20,
            layout: "fit_blur",
            params: {},
            piece_index: 0,
            user_override: false,
            color: { mode: "none" },
          },
        ],
      }),
    );
    const next = reduceDoc(base, { type: "applyPartColorToClip", index: 0 }, defaultCtx);
    expect(next.style.color_filter).toEqual({
      brightness: 5,
      contrast: 0,
      saturation: 10,
      temperature: 40,
    });
    expect(next.layout_segments.every((s) => !("color" in s))).toBe(true);
    // No-op when part has no color override
    expect(reduceDoc(next, { type: "applyPartColorToClip", index: 0 }, defaultCtx)).toBe(next);
  });

  it("applyPartColorToClip from none sets neutral clip filter", () => {
    const base = docFromClip(
      makeClip({
        effective_style: {
          color_filter: { brightness: 5, contrast: 0, saturation: 10, temperature: 40 },
        },
        layout_segments: [
          {
            start: 0,
            end: 20,
            layout: "fit_blur",
            params: {},
            piece_index: 0,
            user_override: false,
            color: { mode: "none" },
          },
        ],
      }),
    );
    const next = reduceDoc(base, { type: "applyPartColorToClip", index: 0 }, defaultCtx);
    expect(next.style.color_filter).toEqual({
      brightness: 0,
      contrast: 0,
      saturation: 0,
      temperature: 0,
    });
    expect("color" in next.layout_segments[0]).toBe(false);
  });

  it("setClipColor writes style.color_filter and patch includes style_override", () => {
    const base = docFromClip(makeClip());
    const values = { brightness: 15, contrast: 5, saturation: 10, temperature: 0 };
    const next = reduceDoc(base, { type: "setClipColor", values }, defaultCtx);
    expect(next.style.color_filter).toEqual(values);
    const patch = diffDocToPatch(base, next);
    expect(patch).toEqual({ style_override: next.style });
  });

  it("V15c: addShape and addSticker append overlays and respect legacy round-trip", () => {
    const legacyEmoji = {
      id: "e-old",
      type: "emoji",
      start: 0,
      end: 3,
      x: 0.2,
      y: 0.3,
      rotation: 0,
      emoji: "🔥",
      style: { size: 160 },
    };
    const base = docFromClip(makeClip({ overlays: [legacyEmoji] }));
    expect(diffDocToPatch(base, base)).toBeNull();
    expect("source" in base.overlays[0]).toBe(false);

    const withShape = reduceDoc(
      base,
      { type: "addShape", shape: "star", t: 2, id: "sh-1" },
      defaultCtx,
    );
    expect(withShape.overlays).toHaveLength(2);
    expect(withShape.overlays[1]).toMatchObject({
      id: "sh-1",
      type: "shape",
      start: 2,
      end: 5,
      style: { shape: "star", w: 240, h: 240 },
    });

    const withSticker = reduceDoc(
      withShape,
      { type: "addSticker", source: { kind: "emoji", emoji: "😂" }, t: 4, id: "st-1" },
      defaultCtx,
    );
    expect(withSticker.overlays).toHaveLength(3);
    expect(withSticker.overlays[2]).toMatchObject({
      id: "st-1",
      type: "sticker",
      source: { kind: "emoji", emoji: "😂" },
      style: { size: 160, opacity: 1 },
    });
    const patch = diffDocToPatch(base, withSticker);
    expect(patch?.overlays).toHaveLength(3);
  });

  it("V15c: enforces 20 sticker cap and 30 shape cap across add, duplicate, and split (including legacy)", () => {
    const nineteenLegacyEmojis = Array.from({ length: 19 }, (_, i) => ({
      id: `e-${i}`,
      type: "emoji",
      start: 0,
      end: 4,
      x: 0.5,
      y: 0.5,
      rotation: 0,
      emoji: "🔥",
      style: { size: 120 },
    }));
    const doc19 = docFromClip(makeClip({ overlays: nineteenLegacyEmojis }));
    const doc20 = reduceDoc(
      doc19,
      { type: "addSticker", source: { kind: "emoji", emoji: "😂" }, t: 1, id: "st-20" },
      defaultCtx,
    );
    expect(doc20.overlays).toHaveLength(20);
    // 21st addSticker, duplicateOverlay, and splitOverlayAt must all be no-ops
    expect(
      reduceDoc(doc20, { type: "addSticker", source: { kind: "emoji", emoji: "👍" }, t: 2, id: "st-21" }, defaultCtx),
    ).toBe(doc20);
    expect(reduceDoc(doc20, { type: "duplicateOverlay", id: "st-20", newId: "st-dup", start: 5 }, defaultCtx)).toBe(doc20);
    expect(reduceDoc(doc20, { type: "splitOverlayAt", id: "st-20", t: 2.5, newId: "st-split" }, defaultCtx)).toBe(doc20);

    const twentyNineArrows = Array.from({ length: 29 }, (_, i) => ({
      id: `a-${i}`,
      type: "arrow",
      start: 0,
      end: 4,
      x: 0.5,
      y: 0.5,
      rotation: 0,
      style: { size: 160 },
    }));
    const doc29 = docFromClip(makeClip({ overlays: twentyNineArrows }));
    const doc30 = reduceDoc(doc29, { type: "addShape", shape: "rect", t: 1, id: "sh-30" }, defaultCtx);
    expect(doc30.overlays).toHaveLength(30);
    expect(reduceDoc(doc30, { type: "addShape", shape: "ellipse", t: 2, id: "sh-31" }, defaultCtx)).toBe(doc30);
    expect(reduceDoc(doc30, { type: "duplicateOverlay", id: "sh-30", newId: "sh-dup", start: 5 }, defaultCtx)).toBe(doc30);
    expect(reduceDoc(doc30, { type: "splitOverlayAt", id: "sh-30", t: 2.5, newId: "sh-split" }, defaultCtx)).toBe(doc30);
  });

  it("V15c: addShape and addSticker default to canvas center x=0.5, y=0.5", () => {
    const base = docFromClip(makeClip({ overlays: [] }));
    const withSh = reduceDoc(base, { type: "addShape", shape: "check", t: 1, id: "sh-c" }, defaultCtx);
    const withStk = reduceDoc(
      withSh,
      { type: "addSticker", source: { kind: "emoji", emoji: "😂" }, t: 2, id: "st-c" },
      defaultCtx,
    );
    expect(withStk.overlays[0].x).toBe(0.5);
    expect(withStk.overlays[0].y).toBe(0.5);
    expect(withStk.overlays[1].x).toBe(0.5);
    expect(withStk.overlays[1].y).toBe(0.5);
  });

  it("V20b: setAspect changes only the aspect and ignores same or unknown ids", () => {
    const doc = docFromClip(makeClip());
    const next = reduceDoc(doc, { type: "setAspect", aspect: "16:9" }, defaultCtx);
    expect(next).toEqual({ ...doc, aspect: "16:9" });
    expect(diffDocToPatch(doc, next)).toEqual({ aspect: "16:9" });
    expect(reduceDoc(doc, { type: "setAspect", aspect: doc.aspect }, defaultCtx)).toBe(doc);
    expect(reduceDoc(doc, { type: "setAspect", aspect: "2:1" }, defaultCtx)).toBe(doc);
  });

  it("V20b: every aspect and back gives the same document", () => {
    const doc = docFromClip(makeClip());
    let d = doc;
    for (const c of CANVASES) {
      d = reduceDoc(d, { type: "setAspect", aspect: c.id }, defaultCtx);
    }
    expect(reduceDoc(d, { type: "setAspect", aspect: doc.aspect }, defaultCtx)).toEqual(doc);
  });
});
