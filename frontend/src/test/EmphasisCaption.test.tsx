import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import casesData from "../../../shared/active_word_layout_cases.json";
import type { CaptionAnimation, SubtitleLine } from "../api/clips";
import type { StylePreset } from "../api/system";
import { ClipSourcePlayer } from "../components/ClipSourcePlayer";
import { resolveEmphasis, shadowOffset, widestActiveRow } from "../editor/emphasis";
import { StylePresetTile } from "../editor/library/StylePresetTile";
import { CaptionSample } from "../editor/picker/CaptionSample";
import { AnimatedTextOverlay } from "../editor/stage/AnimatedTextOverlay";
import { StageCaption } from "../editor/stage/StageCaption";
import { toTextEffectStyle } from "../editor/stage/TextEffects";
import { resolveStageSubtitleBox } from "../editor/stage/TextBoxLayer";
import { hookTextStyle, shadowFilter } from "../editor/stage/textOverlayStyle";
import { previewStyleFromEffective } from "../lib/clipPreview";

vi.mock("../api/system", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../api/system")>()),
  useFonts: () => ({ data: [] }),
}));

const NONE: CaptionAnimation = { mode: "none", type: "pop" };
const POP: CaptionAnimation = { mode: "active", type: "pop" };
const LINE: SubtitleLine = {
  id: 1,
  start: 0.5,
  end: 2,
  text: "satu dua tiga",
  edited: false,
  words: [
    { w: "satu", start: 0.5, end: 0.8 },
    { w: "dua", start: 0.8, end: 1.2 },
    { w: "tiga", start: 1.5, end: 2 },
  ],
};
const CQH_PER_PX = 100 / 1920;

function subtitle(patch: Record<string, unknown>, animation = NONE): Record<string, unknown> {
  return { subtitle: { mode: "highlight_word", size: 104, animation, ...patch } };
}

function renderCaption(patch: Record<string, unknown>, outTime: number, animation = NONE, line = LINE) {
  const preview = previewStyleFromEffective(subtitle(patch, animation));
  const { subtitle: sub, fontFamily } = preview;
  return render(
    <StageCaption
      line={line}
      clipAnimation={animation}
      outTime={outTime}
      style={{
        fontFamily,
        size: sub.assSize,
        color: sub.color,
        highlightColor: sub.highlightColor,
        mode: sub.mode,
        uppercase: false,
        languageMode: "target",
      }}
      language="id"
      reducedMotion={false}
      emphasis={resolveEmphasis(sub, animation)}
      keyword={null}
      effects={toTextEffectStyle(sub)}
    />,
  );
}

function word(text: string): HTMLElement {
  const el = screen.getByText(text).closest<HTMLElement>("[data-word-index]");
  if (!el) throw new Error(`kata ${text} tidak ditemukan`);
  return el;
}

const leftPx = (el: HTMLElement) =>
  540 + Number(/([-\d.]+)cqh/.exec(el.style.left.replace("- ", "-"))?.[1]) / CQH_PER_PX;

describe("EmphasisCaption", () => {
  it("active word scaled in preview", () => {
    renderCaption({ highlight_scale: 1.4 }, 1);
    const expected = casesData.layout_cases.find((c) => c.name === "active_middle")?.expected[0] ?? [];
    ["satu", "dua", "tiga"].forEach((text, i) => {
      expect(leftPx(word(text))).toBeCloseTo(expected[i][0], 0);
    });
    expect(word("dua").style.fontSize).toBe("1.4em");
    expect(word("dua").style.color).toBe("rgb(255, 225, 77)");
    expect(word("satu").style.fontSize).toBe("1em");
  });

  it("pause between words shows no active word", () => {
    const { container } = renderCaption(
      { highlight_scale: 1.4, highlight_box: { enabled: true } },
      1.35,
    );
    expect(["satu", "dua", "tiga"].map((t) => word(t).style.fontSize)).toEqual(["1em", "1em", "1em"]);
    expect(container.querySelector("svg")).toBeNull();
  });

  it("highlight box drawn under active word", () => {
    const { container } = renderCaption(
      { highlight_scale: 1.4, highlight_box: { enabled: true, color: "#FFD21F", padding: 10 } },
      1,
    );
    const svg = container.querySelector("svg");
    expect(svg?.querySelector("path")).toHaveAttribute("fill", "#FFD21F");
    expect(svg?.style.left).toBe(word("dua").style.left);
    expect(svg?.style.top).toBe(word("dua").style.top);
    // The word on the box loses its outline, as in the render.
    expect(word("dua").style.textShadow).toBe("none");
    expect(word("satu").style.textShadow).toBe("");
  });

  it("scale animation multiplies the active word scale", () => {
    renderCaption({ highlight_scale: 1.4 }, 0.9, POP);
    expect(word("dua").style.fontSize).toBe("1.4em");
    expect(word("dua").querySelector<HTMLElement>("[data-word-motion]")?.style.transform).toBe(
      "scale(1.1800)",
    );
  });

  it.each([
    { mode: "word", type: "pop" },
    { mode: "active", type: "sweep" },
    { mode: "active", type: "dim" },
  ] as CaptionAnimation[])("unsupported mode shows plain caption: %o", (animation) => {
    const emphasized = renderCaption(
      { highlight_scale: 1.4, highlight_box: { enabled: true } }, 1, animation,
    ).container.innerHTML;
    expect(emphasized).toBe(renderCaption({}, 1, animation).container.innerHTML);
  });

  it("line box fits the widest scaled row and rows stay at the caption position", () => {
    const patch = { highlight_scale: 1.4, position: { anchor: "bottom", offset_y: 420 } };
    const boxed = previewStyleFromEffective(subtitle({ ...patch, box: { enabled: true, padding: 16 } }));
    const emphasis = resolveEmphasis(boxed.subtitle, NONE);
    const info = resolveStageSubtitleBox(LINE, { preview: boxed, emphasis, keyword: null }, "target", "id");
    const widest = widestActiveRow(["satu", "dua", "tiga"], "Montserrat ExtraBold", 104, " ", 1.4);
    expect(info?.rects[0].w).toBeCloseTo(widest + 32, 2);

    const plain = previewStyleFromEffective(subtitle(patch));
    const plainInfo = resolveStageSubtitleBox(LINE, { preview: plain, emphasis, keyword: null }, "target", "id");
    expect(plainInfo?.rects).toEqual([]);
    expect(plainInfo?.topPct).toBeCloseTo(((1920 - 420 - 104) / 1920) * 100, 3);
    expect(resolveStageSubtitleBox(LINE, { preview: plain, emphasis: null, keyword: null }, "target", "id")).toBeNull();
  });

  it.each(["text", "full"])("a long bilingual original wraps upwards, box width %s", (width) => {
    const original = "this is a rather long original sentence here";
    const line = { ...LINE, text_original: original };
    const patch = { highlight_scale: 1.2, box: { enabled: true, width, padding: 0 } };
    const preview = previewStyleFromEffective(subtitle(patch));
    const emphasis = resolveEmphasis(preview.subtitle, NONE);
    const info = resolveStageSubtitleBox(line, { preview, emphasis, keyword: null }, "bilingual", "id");
    const top = 1920 - 420 - 104 - 2 * 75;
    expect(info?.topPct).toBeCloseTo((top / 1920) * 100, 3);
    expect(info?.rects).toHaveLength(width === "full" ? 1 : 3);
    expect(Math.min(...(info?.rects ?? []).map((r) => r.y))).toBeCloseTo(top, 2);
    const caption = (
      <StageCaption
        line={line} clipAnimation={NONE} outTime={1} language="id" reducedMotion={false}
        style={{
          fontFamily: preview.fontFamily, size: 104, color: "#FFFFFF", highlightColor: "#FFE14D",
          mode: "highlight_word", uppercase: false, languageMode: "bilingual",
        }}
        emphasis={emphasis} keyword={null} effects={null}
      />
    );
    const { container } = render(caption);
    const rows = [...container.querySelectorAll(".editor-caption-original > div")].map((el) => el.textContent);
    expect(rows).toHaveLength(2);
    expect(rows.join(" ")).toBe(original);
    // jsdom drops plain cqh lengths, so the block height is read from the markup.
    expect(renderToStaticMarkup(caption)).toContain(`;height:${((104 + 150) * CQH_PER_PX).toFixed(4)}cqh;`);
  });

  it("picker sample and preset tile show emphasis", () => {
    const style = subtitle({ highlight_scale: 1.4, highlight_box: { enabled: true } }, POP);
    const sample = render(
      <CaptionSample docStyle={style} text="satu dua" language="id" animation={POP} styleMode="highlight_word" timeS={null} />,
    );
    expect(sample.container.querySelector('[data-word-index="1"]')).toHaveStyle({ fontSize: "1.4em" });
    expect(sample.container.querySelector("svg")).not.toBeNull();
    sample.unmount();

    const preset: StylePreset = { id: "x", name: "X", description: "Uji.", style };
    const tile = render(<StylePresetTile preset={preset} active={false} locked={false} onApply={() => {}} />);
    expect(tile.container.querySelector('[data-word-index="3"]')).toHaveStyle({ fontSize: "1.4em" });
  });

  it("active word uses the second font at the matched size", () => {
    const preview = previewStyleFromEffective(subtitle({ highlight_font: "Lilita One" }, NONE));
    const { subtitle: sub, fontFamily } = preview;
    const element = (
      <StageCaption
        line={LINE} clipAnimation={NONE} outTime={1} language="id" reducedMotion={false}
        style={{
          fontFamily, size: sub.assSize, color: sub.color, highlightColor: sub.highlightColor,
          mode: sub.mode, uppercase: false, languageMode: "target",
        }}
        emphasis={resolveEmphasis(sub, NONE)} keyword={null} effects={toTextEffectStyle(sub)}
      />
    );
    render(element);
    const active = word("dua");
    expect(active.style.fontFamily).toBe("Lilita One");
    const wantFontSizeCqh = ((76 * 0.875) / 1920) * 100;
    // jsdom strips plain cqh lengths from style.fontSize, so read it from SSR markup.
    const markup = renderToStaticMarkup(element);
    const activeSpan = /data-word-index="1" style="([^"]+)"/.exec(markup)?.[1] ?? "";
    const gotFontSizeCqh = Number(/font-size:([\d.]+)cqh/.exec(activeSpan)?.[1]);
    expect(gotFontSizeCqh).toBeCloseTo(wantFontSizeCqh, 3);
    const expected = casesData.layout_cases.find((c) => c.name === "second_font_middle_scale_1")?.expected[0] ?? [];
    expect(leftPx(active)).toBeCloseTo(expected[1][0], 0);
  });

  it("word missing in the second font keeps the main font", () => {
    const missingLine: SubtitleLine = {
      ...LINE,
      text: "satu đi tiga",
      words: [
        { w: "satu", start: 0.5, end: 0.8 },
        { w: "đi", start: 0.8, end: 1.2 },
        { w: "tiga", start: 1.5, end: 2 },
      ],
    };
    renderCaption({ highlight_font: "Lilita One", highlight_scale: 1.2 }, 1, NONE, missingLine);
    const active = word("đi");
    expect(active.style.fontFamily).toBe("");
    expect(active.style.fontSize).toBe("1.2em");
  });

  it("highlight box keeps the main font height", () => {
    const plain = renderCaption({ highlight_box: { enabled: true, padding: 10 } }, 1);
    const plainSvg = plain.container.querySelector("svg");
    const plainTop = plainSvg?.style.top;
    const plainHeight = plainSvg?.style.height;
    plain.unmount();

    const sec = renderCaption(
      { highlight_font: "Bangers", highlight_box: { enabled: true, padding: 10 } },
      1,
    );
    const secSvg = sec.container.querySelector("svg");
    expect(secSvg?.style.top).toBe(plainTop);
    expect(secSvg?.style.height).toBe(plainHeight);
  });
});

describe("text shadow preview", () => {
  const SHADOW = { enabled: true, color: "#102030", opacity: 0.6, distance: 8 };
  const offset = `${(shadowOffset(8) * CQH_PER_PX).toFixed(4)}cqh`;
  const FILTER = `drop-shadow(${offset} ${offset} 0 #10203099)`;

  it("shadow uses shared offset, color and opacity", () => {
    const preview = previewStyleFromEffective({ subtitle: { shadow: SHADOW }, hook: { shadow: SHADOW } });
    expect(shadowFilter(preview.subtitle.shadow)).toBe(FILTER);
    expect(shadowFilter(preview.hook.shadow)).toBe(FILTER);
    const off = previewStyleFromEffective({ subtitle: { shadow: { ...SHADOW, enabled: false } } });
    expect(shadowFilter(off.subtitle.shadow)).toBeUndefined();
    expect(shadowFilter({ color: "#000000", opacity: 1, distance: 0, softness: 0 })).toBeUndefined();
  });

  it.each([{}, { highlight_scale: 1.4, highlight_box: { enabled: true } }])(
    "caption text casts the shadow, boxes do not: %o",
    (patch) => {
      const { container } = renderCaption({ ...patch, shadow: SHADOW }, 1);
      const layer = container.querySelector<HTMLElement>("[data-text-shadow]");
      expect(layer?.style.filter).toBe(FILTER);
      expect(layer).toHaveTextContent(/satu\s*dua\s*tiga/);
      expect(layer?.querySelector("svg")).toBeNull();
    },
  );

  // libass fades text and shadow separately, so the shadow shows through half-faded letters. The opacity
  // therefore sits inside the shadow filter, not around it.
  it("hook shadow fades with the text and leaves the box alone", () => {
    const { hook } = previewStyleFromEffective({ hook: { shadow: SHADOW } });
    const { container } = render(
      <AnimatedTextOverlay
        marks={null}
        text="Judul" charCount={5} inType="fade" outType="none" elapsed={0} total={3}
        reducedMotion={false} innerBoxStyle={null} boxLayer={<svg data-testid="box" />} effects={toTextEffectStyle(hook)}
      />,
    );
    const layer = container.querySelector<HTMLElement>("[data-text-shadow]");
    expect(layer?.style.filter).toBe(FILTER);
    expect(layer?.querySelector("svg")).toBeNull();
    expect(layer?.firstElementChild).toHaveStyle({ opacity: "0" });
    expect(screen.getByTestId("box").parentElement).toHaveStyle({ opacity: "0" });
  });

  it("outline width 0 draws no outline", () => {
    const preview = previewStyleFromEffective({ hook: { outline_width: 0 }, subtitle: { outline_width: 0 } });
    expect(preview.subtitle.outlineWidthPx).toBe(0);
    expect(hookTextStyle(preview.hook, preview.fontFamily).textShadow).toBeUndefined();
  });
});

describe("review player", () => {
  it("shows emphasis and shadow of the clip style", () => {
    const { container } = render(
      <QueryClientProvider client={new QueryClient()}>
        <ClipSourcePlayer
          clipId="c"
          projectId="p"
          pieces={[{ project_id: "p", start: 0, end: 10 }]}
          projectRanges={null}
          hookText="Judul"
          hookStyle={{
            enabled: true,
            color: "#FFFFFF",
            outlineColor: "#000000",
            outlineWidthPx: 2,
            topPct: 14,
            durationSec: 3,
            markColor: null,
          }}
          subtitles={[{ ...LINE, start: 0, words: LINE.words?.map((w, i) => (i === 0 ? { ...w, start: 0 } : w)) }]}
          effectiveStyle={{
            ...subtitle({ highlight_scale: 1.4, shadow: { enabled: true } }, POP),
            hook: { shadow: { enabled: true } },
          }}
        />
      </QueryClientProvider>,
    );
    expect(container.querySelector('[data-word-index="0"]')).toHaveStyle({ fontSize: "1.4em" });
    expect(container.querySelectorAll("[data-text-shadow]")).toHaveLength(2);
  });
});
