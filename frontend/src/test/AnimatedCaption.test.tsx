import type { ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { renderWithQuery as render } from "./renderWithQuery";
import type { SubtitleLine } from "../api/clips";
import { DEFAULT_AUDIO } from "../editor/audio/clipAudio";
import type { DocContext, EditDoc } from "../editor/doc";
import { AnimatedCaption } from "../editor/stage/AnimatedCaption";
import { EditorStage } from "../editor/stage/EditorStage";
import { stateAt } from "../editor/textAnimation";
import type { UseClipPlaybackResult } from "../lib/useClipPlayback";

const SAMPLE_LINE: SubtitleLine = {
  id: 1,
  start: 0.5,
  end: 2.0,
  text: "halo semua",
  source: "whisper",
  edited: false,
  words: [
    { w: "halo", start: 0.5, end: 1.0 },
    { w: "semua", start: 1.0, end: 2.0 },
  ],
};

const BASE_STYLE = {
  fontFamily: "Montserrat ExtraBold",
  size: 104,
  color: "#FFFFFF",
  highlightColor: "#FFE14D",
  mode: "line" as const,
  uppercase: false,
  languageMode: "target" as const,
};

function makePlayback(outTime: number): UseClipPlaybackResult {
  return {
    sourceSize: null,
    videoRef: { current: null },
    blurCanvasRef: { current: null },
    segments: [],
    activeSegment: null,
    segmentIndex: 0,
    outTime,
    duration: 10,
    playing: false,
    isEnded: false,
    looping: false,
    setLooping: () => {},
    mediaError: null,
    prefs: { volume: 1, muted: false, rate: 1 },
    updatePrefs: () => {},
    play: async () => {},
    pause: () => {},
    toggle: async () => {},
    seek: () => {},
    seekBy: () => {},
    stepFrame: () => {},
    replay: () => {},
    videoProps: {
      src: "",
      onLoadedMetadata: () => {},
      onTimeUpdate: () => {},
      onError: () => {},
    },
  };
}

describe("AnimatedCaption", () => {
  it("word mode hides future words while keeping them in DOM", () => {
    const { container } = render(
      <AnimatedCaption
        line={SAMPLE_LINE}
        clipAnimation={{ mode: "word", type: "pop" }}
        outTime={0.7}
        style={BASE_STYLE}
        language="id"
        reducedMotion={false}
      />,
    );
    const w0 = container.querySelector('[data-word-index="0"]') as HTMLElement;
    const w1 = container.querySelector('[data-word-index="1"]') as HTMLElement;
    expect(w0).not.toBeNull();
    expect(w1).not.toBeNull();
    expect(w1.style.opacity).toBe("0");
  });

  it("types a word with an emoji without cutting the emoji in half", () => {
    const line = { ...SAMPLE_LINE, text: "A\u{1F3AE}B", words: [{ w: "A\u{1F3AE}B", start: 0.5, end: 2.0 }] };
    const frames = Array.from({ length: 12 }, (_, frame) => {
      const { container, unmount } = render(
        <AnimatedCaption
          line={line}
          clipAnimation={{ mode: "word", type: "typewriter" }}
          outTime={0.5 + frame / 100}
          style={BASE_STYLE}
          language="id"
          reducedMotion={false}
        />,
      );
      const shown = container.querySelector('[data-word-index="0"]')?.firstChild?.textContent ?? "";
      unmount();
      return shown;
    });
    expect(frames).toContain("A\u{1F3AE}");
    expect(frames.filter((text) => /[\uD800-\uDFFF]/u.test(text))).toEqual([]);
  });

  it("paused mid pop shows mid state matching textAnimation fixture", () => {
    const { container } = render(
      <AnimatedCaption
        line={SAMPLE_LINE}
        clipAnimation={{ mode: "word", type: "pop" }}
        outTime={1.06}
        style={BASE_STYLE}
        language="id"
        reducedMotion={false}
      />,
    );
    const w1 = container.querySelector('[data-word-index="1"]') as HTMLElement;
    const expected = stateAt("word", "pop", 0.06);
    expect(w1.style.transform).toContain(`scale(${expected.scale.toFixed(4)})`);
  });

  it("sweep word stays visible with outline", () => {
    const { container } = render(
      <AnimatedCaption
        line={SAMPLE_LINE}
        clipAnimation={{ mode: "active", type: "sweep" }}
        outTime={1.5}
        style={BASE_STYLE}
        language="id"
        reducedMotion={false}
      />,
    );
    const w1 = container.querySelector('[data-word-index="1"]') as HTMLElement;
    expect(w1.style.webkitTextFillColor).toBe("");
    expect(w1.style.backgroundImage).toBe("");
    const fill = w1.querySelector(".editor-sweep-fill") as HTMLElement;
    expect(fill).not.toBeNull();
    const expected = stateAt("active", "sweep", 0.5, { gap: 1.0 });
    const pct = Math.round((expected.sweep ?? 0) * 100);
    expect(fill.style.clipPath).toBe(`inset(0 ${100 - pct}% 0 0)`);
    expect(fill.style.color).toBe("rgb(255, 225, 77)");
  });

  it("active dim lowers other words to 0.45", () => {
    const { container } = render(
      <AnimatedCaption
        line={SAMPLE_LINE}
        clipAnimation={{ mode: "active", type: "dim" }}
        outTime={1.2}
        style={BASE_STYLE}
        language="id"
        reducedMotion={false}
      />,
    );
    const w0 = container.querySelector('[data-word-index="0"]') as HTMLElement;
    const w1 = container.querySelector('[data-word-index="1"]') as HTMLElement;
    expect(w0.style.opacity).toBe("0.45");
    expect(w1.style.opacity).toBe("1");
  });

  it("reduced motion shows end state without transform", () => {
    const { container } = render(
      <AnimatedCaption
        line={SAMPLE_LINE}
        clipAnimation={{ mode: "word", type: "pop" }}
        outTime={1.06}
        style={BASE_STYLE}
        language="id"
        reducedMotion={true}
      />,
    );
    const w1 = container.querySelector('[data-word-index="1"]') as HTMLElement;
    expect(w1.style.opacity).toBe("1");
    expect(w1.style.transform).toBe("");
  });

  it("highlight color on current word for line mode without animation", () => {
    const { container } = render(
      <AnimatedCaption
        line={SAMPLE_LINE}
        clipAnimation={{ mode: "none", type: "pop" }}
        outTime={1.2}
        style={{ ...BASE_STYLE, mode: "highlight_word" }}
        language="id"
        reducedMotion={false}
      />,
    );
    const w1 = container.querySelector('[data-word-index="1"]') as HTMLElement;
    expect(w1.style.color).toBe("rgb(255, 225, 77)");
  });

  it("bilingual shows original small and static", () => {
    const biLine: SubtitleLine = {
      ...SAMPLE_LINE,
      text_original: "hello all",
    };
    const { container } = render(
      <AnimatedCaption
        line={biLine}
        clipAnimation={{ mode: "word", type: "pop" }}
        outTime={0.6}
        style={{ ...BASE_STYLE, languageMode: "bilingual" }}
        language="id"
        reducedMotion={false}
      />,
    );
    const orig = container.querySelector(".editor-caption-original") as HTMLElement;
    expect(orig).not.toBeNull();
    expect(orig.textContent).toBe("hello all");
    expect(orig.style.transform).toBe("");
  });

  describe("original text and word color match the render", () => {
    const LONG_ORIGINAL = "this is a rather long original sentence that does not fit";
    const MODES = [
      ["bilingual", "none", false],
      ["original", "none", false],
      ["bilingual", "word", true],
      ["original", "active", true],
      ["target", "none", true],
    ] as const;

    type CaptionProps = ComponentProps<typeof AnimatedCaption>;

    function bilingualCaption(props: Partial<CaptionProps> = {}, style: Partial<CaptionProps["style"]> = {}) {
      return (
        <AnimatedCaption
          line={{ ...SAMPLE_LINE, text_original: LONG_ORIGINAL }}
          clipAnimation={{ mode: "none", type: "pop" }}
          outTime={1.8}
          style={{ ...BASE_STYLE, languageMode: "bilingual", ...style }}
          language="id"
          reducedMotion={false}
          {...props}
        />
      );
    }

    function renderOriginal(props: Partial<CaptionProps> = {}): HTMLElement {
      const { container } = render(bilingualCaption(props));
      const original = container.querySelector<HTMLElement>(".editor-caption-original");
      if (!original) throw new Error("original text is missing");
      return original;
    }

    it("unboxed original is opaque and wraps in the browser", () => {
      const original = renderOriginal();
      expect(original.textContent).toBe(LONG_ORIGINAL);
      expect(original.style.opacity).toBe("");
      expect(original.style.whiteSpace).toBe("");
      expect(original.style.marginBottom).toBe("");
      expect(original.style.position).toBe("");
    });

    // Size 104 draws the original at 75 px; libass ignores the line gap that Poppins has.
    it.each(["Montserrat ExtraBold", "Poppins Black"])("unboxed %s rows are as high as their font size", (fontFamily) => {
      // jsdom drops plain cqh lengths, so the row height is read from the markup.
      expect(renderToStaticMarkup(bilingualCaption({}, { fontFamily }))).toContain(
        `line-height:${(75 / 1920) * 100}cqh`,
      );
    });

    it("animated unboxed original sits above the main text without moving it", () => {
      const original = renderOriginal({ clipAnimation: { mode: "word", type: "pop" } });
      expect(original.style.position).toBe("absolute");
      // 0.65 row above the center of the first main row, so 0.15 row above its top edge.
      const gap = /calc\(100% \+ ([\d.]+)cqh\)/.exec(original.style.bottom);
      expect(Number(gap?.[1])).toBeCloseTo(((0.15 * 104) / 1920) * 100, 3);
    });

    it.each([false, true])("static caption colors the spoken word only in target mode, boxed %s", (boxed) => {
      for (const [languageMode, animation, colored] of MODES) {
        const { container } = render(
          bilingualCaption(
            { boxed, clipAnimation: { mode: animation, type: "pop" } },
            { mode: "highlight_word", languageMode },
          ),
        );
        const colors = [...container.querySelectorAll<HTMLElement>("[data-word-index]")].map((el) => el.style.color);
        expect(colors.some(Boolean), `${languageMode} ${animation}`).toBe(colored);
      }
    });

    const APPROX_WORDS = SAMPLE_LINE.words?.map((w) => ({ ...w, approx: true }));
    const UNTIMED_LINES: [string, SubtitleLine][] = [
      ["translated", { ...SAMPLE_LINE, source: "translated" }],
      ["approximately timed", { ...SAMPLE_LINE, words: APPROX_WORDS }],
      ["wordless", { ...SAMPLE_LINE, words: [] }],
    ];

    it.each(UNTIMED_LINES)("%s target line is colored only when animated", (_kind, line) => {
      for (const boxed of [false, true]) {
        for (const [mode, colored] of [["none", false], ["word", true]] as const) {
          const { container } = render(
            bilingualCaption(
              { line, boxed, clipAnimation: { mode, type: "pop" } },
              { mode: "highlight_word", languageMode: "target" },
            ),
          );
          const colors = [...container.querySelectorAll<HTMLElement>("[data-word-index]")].map((el) => el.style.color);
          expect(colors.some(Boolean), `boxed ${boxed}, ${mode}`).toBe(colored);
        }
      }
    });
  });

  it("breaks match breakLines when animated", () => {
    const longLine: SubtitleLine = {
      id: 2,
      start: 0.0,
      end: 3.0,
      text: "ini adalah kalimat yang sangat panjang sekali untuk dua baris",
      edited: true,
      words: [],
    };
    const { container } = render(
      <AnimatedCaption
        line={longLine}
        clipAnimation={{ mode: "word", type: "pop" }}
        outTime={1.0}
        style={BASE_STYLE}
        language="id"
        reducedMotion={false}
      />,
    );
    expect(container.querySelectorAll("br").length).toBeGreaterThanOrEqual(1);
  });

  it("hook animation does not move selection box and renders only active line in EditorStage", () => {
    const lines: SubtitleLine[] = Array.from({ length: 40 }, (_, i) => ({
      id: i,
      start: i * 1.5,
      end: (i + 1) * 1.5 - 0.1,
      text: `baris ke ${i}`,
      edited: true,
      words: [],
    }));
    const doc: EditDoc = {
      aspect: "9:16",
      pieces: [{ project_id: "p1", start: 0, end: 60 }],
      hook_text: "Hook Uji",
      hook_marks: [],
      subtitles: lines,
      overlays: [],
      effects: [],
      audio: DEFAULT_AUDIO,
      source_label_on: false,
      source_credit_on: false,
      cover: null,
      bumpers: null,
      layout_segments: [{ piece_index: 0, start: 0, end: 60, layout: "fit_blur", user_override: false, params: {} }],
      style: {
        font_family: "Montserrat ExtraBold",
        hook: {
          enabled: true,
          duration: 3.0,
          size: 96,
          color: "#FFFFFF",
          outline_color: "#000000",
          outline_width: 7,
          position: { anchor: "top", offset_y: 260 },
          box: { enabled: false, color: "#000000", opacity: 0.6, padding: 16, radius: 12 },
          animation: { in: "pop", out: "none" },
        },
        subtitle: {
          enabled: true,
          mode: "line",
          size: 104,
          color: "#FFFFFF",
          outline_color: "#000000",
          outline_width: 8,
          highlight_color: "#FFE14D",
          uppercase: false,
          words_per_line: 4,
          box: { enabled: false, color: "#000000", opacity: 0.6, padding: 16, radius: 12 },
          speaker_emoji: false,
          position: { anchor: "bottom", offset_y: 420 },
          language_mode: "target",
          animation: { mode: "word", type: "pop" },
        },
      },
    };
    const ctx: DocContext = {
      duration: 60,
      language: "id",
      boundaries: [0, 60],
      hasFacecam: false,
      autoLayout: null,
    };
    const { container } = render(
      <EditorStage
        doc={doc}
        ctx={ctx}
        playback={makePlayback(0.05)}
        selection={{ kind: "hook" }}
        onSelect={() => {}}
        safeArea={false}
        onToggleSafeArea={() => {}}
      />,
    );
    const hookEl = container.querySelector('[data-stage-key="hook"]') as HTMLElement;
    expect(hookEl).not.toBeNull();
    expect(hookEl.style.transform).toBe("");
    const animInner = hookEl.querySelector(".editor-anim-inner") as HTMLElement;
    expect(animInner).not.toBeNull();
    expect(animInner.style.transform).toContain("scale(");
    // Only the active subtitle line at outTime=0.05 is rendered (3 word spans for "baris ke 0", not 40*3)
    expect(container.querySelectorAll("[data-word-index]").length).toBe(3);
  });

  it("hook box animates with text", () => {
    const doc: EditDoc = {
      aspect: "9:16",
      pieces: [{ project_id: "p1", start: 0, end: 10 }],
      hook_text: "Hook Kotak",
      hook_marks: [],
      subtitles: [],
      overlays: [],
      effects: [],
      audio: DEFAULT_AUDIO,
      source_label_on: false,
      source_credit_on: false,
      cover: null,
      bumpers: null,
      layout_segments: [{ piece_index: 0, start: 0, end: 10, layout: "fit_blur", user_override: false, params: {} }],
      style: {
        font_family: "Montserrat ExtraBold",
        hook: {
          enabled: true,
          duration: 3.0,
          size: 96,
          color: "#FFFFFF",
          outline_color: "#000000",
          outline_width: 7,
          position: { anchor: "top", offset_y: 260 },
          box: { enabled: true, color: "#000000", opacity: 0.6, padding: 16, radius: 12 },
          animation: { in: "pop", out: "none" },
        },
        subtitle: { enabled: false },
      },
    };
    const ctx: DocContext = {
      duration: 10,
      language: "id",
      boundaries: [0, 10],
      hasFacecam: false,
      autoLayout: null,
    };
    const { container } = render(
      <EditorStage
        doc={doc}
        ctx={ctx}
        playback={makePlayback(0.05)}
        selection={{ kind: "hook" }}
        onSelect={() => {}}
        safeArea={false}
        onToggleSafeArea={() => {}}
      />,
    );
    const hookEl = container.querySelector('[data-stage-key="hook"]') as HTMLElement;
    expect(hookEl.style.backgroundColor).toBe("");
    expect(hookEl.style.transform).toBe("");
    const animInner = hookEl.querySelector(".editor-anim-inner") as HTMLElement;
    const boxPath = animInner.querySelector("svg.editor-text-box-layer path");
    expect(boxPath).not.toBeNull();
    expect(boxPath?.getAttribute("fill-opacity")).toBe("0.6");
    expect(animInner.style.transform).toContain("scale(");
  });
});
