import { render } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { SubtitleLine } from "../api/clips";
import { resolveCaptionLook } from "../editor/keyword/captionLook";
import type { TextMark } from "../editor/keyword/textMarks";
import { CaptionSample } from "../editor/picker/CaptionSample";
import { StageCaption } from "../editor/stage/StageCaption";
import { resolveStageSubtitleBox } from "../editor/stage/TextBoxLayer";
import { previewStyleFromEffective } from "../lib/clipPreview";

vi.mock("../api/system", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../api/system")>()),
  useFonts: () => ({ data: [] }),
}));

const marks = (...positions: number[]): TextMark[] => positions.map((i) => ({ i, by: "user" }));
const LINE: SubtitleLine = {
  id: 1,
  start: 1,
  end: 3,
  text: "harga beras naik",
  marks: marks(1),
  words: [
    { w: "harga", start: 1, end: 1.4 },
    { w: "beras", start: 1.5, end: 2 },
    { w: "naik", start: 2.1, end: 3 },
  ],
};
const FADE = { mode: "word", type: "fade" };
const BOX = { enabled: true, color: "#111111", padding: 10 };

interface Options {
  line?: SubtitleLine;
  before?: number;
  reducedMotion?: boolean;
}

function draw(patch: Record<string, unknown>, outTime: number, options: Options = {}): HTMLElement {
  const { line = LINE, before = 0, reducedMotion = false } = options;
  const preview = previewStyleFromEffective({
    subtitle: { mode: "keyword", size: 64, highlight_scale: 2, highlight_color: "#FFD21F", ...patch },
  });
  const look = resolveCaptionLook(preview, line, before, "target");
  const { subtitle, fontFamily } = look.preview;
  return render(
    <StageCaption
      line={line}
      clipAnimation={subtitle.animation}
      outTime={outTime}
      style={{
        fontFamily,
        size: subtitle.assSize,
        color: subtitle.color,
        highlightColor: subtitle.highlightColor,
        mode: subtitle.mode,
        uppercase: subtitle.uppercase,
        languageMode: "target",
      }}
      language="id"
      reducedMotion={reducedMotion}
      emphasis={look.emphasis}
      keyword={look.keyword}
      effects={null}
    />,
  ).container;
}

const wordsOf = (root: HTMLElement) => Array.from(root.querySelectorAll<HTMLElement>("[data-word-index]"));
const place = (word: HTMLElement) => [word.style.left, word.style.top, word.style.fontSize];
const isShown = (word: HTMLElement) =>
  word.querySelector<HTMLElement>("[data-word-motion]")?.style.opacity !== "0";
const boxColors = (root: HTMLElement) =>
  Array.from(root.querySelectorAll("svg path")).map((path) => path.getAttribute("fill"));

describe("KeywordCaption", () => {
  it("colors and enlarges the marked word only", () => {
    const [first, keyword] = wordsOf(draw({}, 2));
    expect(keyword.style.color).toBe("rgb(255, 210, 31)");
    expect(keyword.style.fontSize).toBe("2em");
    expect(first.style.color).toBe("");
    expect(first.style.fontSize).toBe("1em");
  });

  it("keeps every word in one place from the first to the last moment", () => {
    const atStart = wordsOf(draw({ animation: FADE }, 1)).map(place);
    const atEnd = wordsOf(draw({ animation: FADE }, 2.99)).map(place);
    expect(atStart).toEqual(atEnd);
    expect(atStart).toHaveLength(3);
  });

  it("hides words that are not spoken yet, and shows all of them with reduced motion", () => {
    expect(wordsOf(draw({ animation: FADE }, 1.45)).map(isShown)).toEqual([true, false, false]);
    expect(wordsOf(draw({ animation: FADE }, 1.45, { reducedMotion: true })).map(isShown)).toEqual([
      true, true, true,
    ]);
    expect(wordsOf(draw({}, 1)).map(isShown)).toEqual([true, true, true]);
  });

  it("shows the box together with the first word of its phrase", () => {
    const line = { ...LINE, marks: marks(1, 2) };
    expect(boxColors(draw({ animation: FADE, highlight_box: BOX }, 1.45, { line }))).toEqual([]);
    expect(boxColors(draw({ animation: FADE, highlight_box: BOX }, 1.55, { line }))).toEqual(["#111111"]);
  });

  it("repeats the box colors over the keywords of the whole clip", () => {
    const line = { ...LINE, marks: marks(0, 2) };
    const box = { ...BOX, colors: ["#AA0000", "#00AA00", "#0000AA"] };
    expect(boxColors(draw({ highlight_box: box }, 2, { line, before: 2 }))).toEqual(["#0000AA", "#AA0000"]);
  });

  it("draws a word without letters neither as text nor as a box, but counts it for the colors", () => {
    const line = { ...LINE, text: "harga {} naik", marks: marks(1), words: [] };
    const root = draw({ highlight_box: BOX }, 2, { line });
    expect(wordsOf(root).map((word) => word.textContent)).toEqual(["harga", "naik"]);
    expect(boxColors(root)).toEqual([]);
  });

  it("spreads the words evenly when the stored times belong to another text", () => {
    const line = { ...LINE, words: [{ w: "harga", start: 1, end: 3 }] };
    expect(wordsOf(draw({ animation: FADE }, 1.7, { line })).map(isShown)).toEqual([true, true, false]);
  });

  it("draws an unmarked line like a plain one", () => {
    const line = { ...LINE, marks: undefined, animation: { mode: "active", type: "pop" } as const };
    const root = draw({}, 1.6, { line });
    expect(wordsOf(root)).toHaveLength(0);
    expect(root.textContent).toBe("harga beras naik");
  });
});

describe("place of a keyword line on the stage", () => {
  const info = (patch: Record<string, unknown>, line = LINE, mode: "target" | "bilingual" = "target") => {
    const preview = previewStyleFromEffective({
      subtitle: { mode: "keyword", size: 100, highlight_scale: 2, position: { anchor: "bottom", offset_y: 400 }, ...patch },
    });
    return resolveStageSubtitleBox(line, resolveCaptionLook(preview, line, 0, mode), mode, "id");
  };
  const topPx = (value: ReturnType<typeof info>) => ((value?.topPct ?? 0) / 100) * 1920;

  it("makes room above for the taller row and ends at the same distance from the edge", () => {
    expect(topPx(info({}))).toBeCloseTo(1920 - 400 - 200, 3);
    expect(info({})?.rects).toEqual([]);
    expect(topPx(info({ position: { anchor: "top", offset_y: 300 } }))).toBeCloseTo(300, 3);
    expect(topPx(info({ position: { anchor: "middle", offset_y: 0 } }))).toBeCloseTo(960 - 100, 3);
  });

  it("surrounds the whole row and the original text with the line box", () => {
    const line = { ...LINE, text_original: "rice price" };
    const box = { enabled: true, padding: 0, width: "text" };
    const both = info({ box }, line, "bilingual");
    expect(both?.rects).toHaveLength(2);
    const [original, row] = both?.rects ?? [];
    expect(row).toMatchObject({ h: 200 });
    expect(row.y).toBeCloseTo(1320, 3);
    expect(original.y + original.h).toBeCloseTo(row.y, 3);
    expect(topPx(both)).toBeCloseTo(original.y, 3);
    const [full] = info({ box: { ...box, width: "full" } }, line, "bilingual")?.rects ?? [];
    expect(full).toMatchObject({ x: 0, w: 1080 });
    expect(full.h).toBeCloseTo(original.h + 200, 3);
  });
});

it("marks one word in the samples of keyword mode", () => {
  const sample = (styleMode: "line" | "keyword") =>
    render(
      <CaptionSample
        docStyle={{ subtitle: { box: { enabled: true } } }}
        text="satu dua tiga" language="id" animation={{ mode: "none", type: "pop" }} styleMode={styleMode} timeS={null}
      />,
    ).container.querySelectorAll("[data-keyword]");
  expect(sample("line")).toHaveLength(0);
  expect(Array.from(sample("keyword")).map((word) => word.textContent)).toEqual(["dua"]);
});
