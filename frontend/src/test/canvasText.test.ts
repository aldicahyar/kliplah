import { describe, expect, it } from "vitest";
import canvasCases from "../../../shared/canvas_cases.json";
import { canvasFor, captionMaxWidth } from "../editor/canvas";
import { balanceBreakLines, glueForLanguage, tokenizeText } from "../editor/captionLayout";
import { stickerState } from "../editor/stickerKeyframes";
import { boxedWrappedRows, subtitleBoxLayout } from "../editor/textBox";
import { zoomWindow } from "../editor/videoEffects";
import { assLineHeightCqh, assSizeToCqh, previewStyleFromEffective } from "../lib/clipPreview";
import { hookMaxWidth } from "../lib/wrapText";

describe("Task 2 canvas-aware text and effects", () => {
  it("matches every shared hook_max_chars case", () => {
    for (const row of canvasCases.hook_max_chars) {
      expect(hookMaxWidth(row.size, canvasFor(row.aspect)), `${row.aspect} ${row.size}`).toBe(
        row.expected,
      );
    }
  });

  it("matches every shared zoom_window case", () => {
    for (const row of canvasCases.zoom_window) {
      const [x0, y0] = zoomWindow(row.scale, row.cx, row.cy, canvasFor(row.aspect));
      expect(x0, `${row.aspect} x0`).toBeCloseTo(row.expected[0], 4);
      expect(y0, `${row.aspect} y0`).toBeCloseTo(row.expected[1], 4);
    }
  });

  it("matches every shared sticker_center case", () => {
    for (const row of canvasCases.sticker_center) {
      const st = stickerState(
        {
          id: "stk-1",
          type: "sticker",
          rotation: 0,
          source: { kind: "emoji", emoji: "🔥" },
          ...row.overlay,
        },
        row.t,
        undefined,
        canvasFor(row.aspect),
      );
      expect(st.cxPx, `${row.aspect} t=${row.t} cx`).toBeCloseTo(row.expected[0], 4);
      expect(st.cyPx, `${row.aspect} t=${row.t} cy`).toBeCloseTo(row.expected[1], 4);
    }
  });

  it("converts reference offsets and font percentages in previewStyleFromEffective for 16:9", () => {
    const fonts = [{ family: "Montserrat ExtraBold", ass_em_scale: 0.64 }];
    const wide = canvasFor("16:9");
    const out = previewStyleFromEffective({}, fonts, wide);
    expect(out.subtitle.offsetY).toBe(236);
    expect(out.hook.offsetY).toBe(146);
    expect(out.subtitle.fontPct).toBeCloseTo(assSizeToCqh(104, 0.64, wide), 5);
    expect(out.subtitle.fontPct).toBeCloseTo(((104 * 0.64) / 1080) * 100, 5);
    expect(out.subtitle.lineHeightPct).toBeCloseTo(assLineHeightCqh(104, wide), 5);
    expect(out.subtitle.lineHeightPct).toBeCloseTo((104 / 1080) * 100, 5);
  });

  it("wraps wider on 16:9 and sizes full-width boxes to the canvas width", () => {
    const sentence = "Ini contoh kalimat subtitel yang lumayan panjang untuk menguji lebar baris di layar lebar";
    const tokens = tokenizeText(sentence, "id");
    const glue = glueForLanguage("id");
    const narrowRows = balanceBreakLines(tokens, "Montserrat ExtraBold", 96, captionMaxWidth(canvasFor("9:16")), glue);
    const wideRows = balanceBreakLines(tokens, "Montserrat ExtraBold", 96, captionMaxWidth(canvasFor("16:9")), glue);
    expect(wideRows.length).toBeLessThan(narrowRows.length);

    const wide = canvasFor("16:9");
    const rowTexts = boxedWrappedRows(sentence, "Montserrat ExtraBold", 96, "id", captionMaxWidth(wide)).map((r) =>
      r.join(glue),
    );
    const layout = subtitleBoxLayout(
      rowTexts,
      null,
      "Montserrat ExtraBold",
      96,
      "bottom",
      236,
      {
        enabled: true,
        color: "#000000",
        opacity: 0.7,
        padding: 16,
        radius: 0,
        width: "full",
        filled: true,
        outlineWidth: 0,
      },
      wide,
    );
    expect(layout.rects[0].x).toBe(0);
    expect(layout.rects[0].w).toBe(1920);
  });
});
