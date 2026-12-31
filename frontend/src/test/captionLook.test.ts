import { describe, expect, it } from "vitest";
import type { SubtitleLine } from "../api/clips";
import { keywordsBefore, resolveCaptionLook } from "../editor/keyword/captionLook";
import type { TextMark } from "../editor/keyword/textMarks";
import { activeSubtitleLineAt, previewStyleFromEffective } from "../lib/clipPreview";

const marks = (...positions: number[]): TextMark[] => positions.map((i) => ({ i, by: "auto" }));
const LINE: SubtitleLine = { id: 1, start: 0, end: 2, text: "harga beras naik", marks: marks(1) };

function look(patch: Record<string, unknown>, line = LINE, mode: "target" | "bilingual" | "original" = "target") {
  const preview = previewStyleFromEffective({ subtitle: { mode: "keyword", highlight_scale: 2, ...patch } });
  return resolveCaptionLook(preview, line, 3, mode);
}

describe("resolveCaptionLook", () => {
  it("draws keywords only in keyword mode and only on a marked line", () => {
    expect(look({}).keyword).toMatchObject({ marks: [1], scale: 2, before: 3 });
    expect(look({}).emphasis).toBeNull();
    expect(look({}, { ...LINE, marks: undefined }).keyword).toBeNull();
    expect(look({ mode: "line" }).keyword).toBeNull();
    expect(look({ mode: "highlight_word" }).keyword).toBeNull();
  });

  it("ignores the marks while the original text is shown", () => {
    const translated = { ...LINE, text_original: "rice price goes up" };
    expect(look({}, translated, "original").keyword).toBeNull();
    expect(look({}, translated, "bilingual").keyword).not.toBeNull();
    expect(look({}, LINE, "original").keyword).not.toBeNull();
  });

  it("treats an active word animation as none in keyword mode", () => {
    const active = { mode: "active", type: "pop" } as const;
    expect(look({ animation: active }).animation.mode).toBe("none");
    expect(look({}, { ...LINE, animation: active }).animation.mode).toBe("none");
    expect(look({ mode: "line", animation: active }).animation.mode).toBe("active");
    expect(look({ animation: { mode: "word", type: "blur" } }).animation.type).toBe("blur");
  });

  it("uses the color of the line for its plain text in every mode", () => {
    const pink = { ...LINE, color: "#FF8FC7" };
    for (const mode of ["line", "highlight_word", "keyword"]) {
      const { preview } = look({ mode, color: "#FFFFFF", highlight_color: "#FFD21F" }, pink);
      expect(preview.subtitle.color).toBe("#FF8FC7");
      expect(preview.subtitle.highlightColor).toBe("#FFD21F");
    }
  });

  it("keeps the spoken word at 160% when a larger scale is left over from keyword mode", () => {
    expect(look({ mode: "highlight_word", highlight_scale: 2.4 }).emphasis?.scale).toBe(1.6);
    expect(look({ highlight_scale: 2.4 }).keyword?.scale).toBe(2.4);
  });
});

describe("keywordsBefore", () => {
  const lines: SubtitleLine[] = [
    { id: 5, start: 4, end: 5, text: "e", marks: marks(0) },
    { id: 1, start: 0, end: 1, text: "a b c d", marks: marks(0, 1, 3) },
    { id: 2, start: 2, end: 3, text: "a b", marks: marks(0), text_original: "x y" },
  ];

  it("counts phrases by time, whatever the order of the lines", () => {
    expect([1, 2, 5, 99].map((id) => keywordsBefore(lines, id, "target"))).toEqual([0, 2, 3, 0]);
  });

  it("does not count marks that are not shown", () => {
    expect(keywordsBefore(lines, 5, "original")).toBe(2);
  });
});

describe("activeSubtitleLineAt", () => {
  it("keeps the marks and the color of a stored line", () => {
    expect(activeSubtitleLineAt([{ ...LINE, color: "#8FD3FF" }], 1)).toMatchObject({
      id: 1, marks: marks(1), color: "#8FD3FF",
    });
    expect(activeSubtitleLineAt([{ ...LINE, marks: undefined }], 1)?.marks).toBeUndefined();
  });
});
