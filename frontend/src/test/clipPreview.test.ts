import { describe, expect, it } from "vitest";
import {
  assLineHeightCqh,
  assSizeToCqh,
  DEFAULT_ASS_EM_SCALE,
  extractClipSentences,
  normalizeClipPieces,
  previewStyleFromEffective,
  resolveAssEmScale,
  resolveHookOverlayStyle,
  resolvePiecePlaybackSegments,
} from "../lib/clipPreview";

describe("clipPreview helpers", () => {
  it("normalizes both start/end and start_sec/end_sec clip pieces", () => {
    const pieces = normalizeClipPieces(
      [
        { start_sec: 12.5, end_sec: 45 },
        { project_id: "proj-2", start: 100, end: 120 },
      ],
      "proj-1",
    );
    expect(pieces).toEqual([
      { projectId: "proj-1", start: 12.5, end: 45 },
      { projectId: "proj-2", start: 100, end: 120 },
    ]);
  });

  it("maps non-ranged and ranged pieces to the matching /api/projects/{id}/proxy URL and local offsets", () => {
    const pieces = normalizeClipPieces(
      [
        { start: 75, end: 95 },
        { start: 610, end: 630 },
      ],
      "proj-r",
    );

    expect(resolvePiecePlaybackSegments(pieces, null)).toEqual([
      {
        index: 0,
        src: "/api/projects/proj-r/proxy",
        localStart: 75,
        localEnd: 95,
        sourceStart: 75,
        sourceEnd: 95,
      },
      {
        index: 1,
        src: "/api/projects/proj-r/proxy",
        localStart: 610,
        localEnd: 630,
        sourceStart: 610,
        sourceEnd: 630,
      },
    ]);

    expect(
      resolvePiecePlaybackSegments(pieces, [
        [60, 300],
        [600, 900],
      ]),
    ).toEqual([
      {
        index: 0,
        src: "/api/projects/proj-r/proxy?range=0",
        localStart: 15,
        localEnd: 35,
        sourceStart: 75,
        sourceEnd: 95,
      },
      {
        index: 1,
        src: "/api/projects/proj-r/proxy?range=1",
        localStart: 10,
        localEnd: 30,
        sourceStart: 610,
        sourceEnd: 630,
      },
    ]);
  });

  it("extracts transcript sentences overlapping clip pieces in order without duplicates", () => {
    const transcript = {
      sentences: [
        { i: 0, start: 0, end: 10, text: "Di luar rentang awal." },
        { i: 1, start: 18, end: 25, text: "Kalimat pembuka klip." },
        { i: 2, start: 25, end: 34, text: "Kalimat tengah klip." },
        { i: 3, start: 50, end: 58, text: "Jeda di luar bagian." },
        { i: 4, start: 78, end: 88, text: "Bagian kedua klip." },
      ],
    };
    const pieces = normalizeClipPieces(
      [
        { start: 20, end: 32 },
        { start: 80, end: 90 },
      ],
      "proj-1",
    );
    expect(extractClipSentences(transcript, pieces)).toEqual([
      { i: 1, start: 18, end: 25, text: "Kalimat pembuka klip." },
      { i: 2, start: 25, end: 34, text: "Kalimat tengah klip." },
      { i: 4, start: 78, end: 88, text: "Bagian kedua klip." },
    ]);
  });

  it("derives hook overlay position and outline from project style + clip style_override", () => {
    const overlay = resolveHookOverlayStyle(
      {
        hook: {
          enabled: true,
          color: "#FFFFFF",
          outline_color: "#000000",
          outline_width: 7,
          position: { anchor: "top", offset_y: 260 },
        },
      },
      {
        hook: {
          color: "#FFD21F",
          position: { anchor: "top", offset_y: 384 },
        },
      },
    );
    expect(overlay).toEqual({
      enabled: true,
      color: "#FFD21F",
      outlineColor: "#000000",
      outlineWidthPx: 2,
      topPct: 20,
      durationSec: 3,
    });
  });
});

// --- V2 P-16/P-17: preview follows the clip's layout segments and shows its subtitles ----------------------
import {
  activeLayoutAt,
  activeSubtitleAt,
  cropObjectPositionPct,
  hookVisibleAt,
  layoutLabel,
  locateOutputTime,
  outputTimeAt,
  resolveSubtitleOverlayStyle,
  wholeClipLayout,
} from "../lib/clipPreview";

describe("layout-aware preview helpers", () => {
  const segs = [
    { start: 0, end: 2.4, layout: "fit_blur", params: {}, piece_index: 0 },
    { start: 2.4, end: 5.3, layout: "face_crop", params: { x: 0.6893, zoom: 1 }, piece_index: 0 },
  ];

  it("picks the layout segment at an output time", () => {
    expect(activeLayoutAt(segs, 0)?.layout).toBe("fit_blur");
    expect(activeLayoutAt(segs, 3)?.layout).toBe("face_crop");
    expect(activeLayoutAt(segs, 99)?.layout).toBe("face_crop"); // past the end: last segment
    expect(activeLayoutAt([], 1)).toBeNull();
    expect(activeLayoutAt("bad", 1)).toBeNull();
  });

  it("maps a face crop x to the same window the renderer cuts", () => {
    // 16:9 source: crop width 0.3164; x=0.5 centered, x at the edges clamps
    expect(cropObjectPositionPct(0.5, 16 / 9)).toBeCloseTo(50, 5);
    expect(cropObjectPositionPct(0.05, 16 / 9)).toBe(0);
    expect(cropObjectPositionPct(0.98, 16 / 9)).toBe(100);
    expect(cropObjectPositionPct(0.6893, 16 / 9)).toBeCloseTo(77.7, 1);
  });

  it("turns the player position into clip output time across pieces", () => {
    const playback = [
      { index: 0, src: "a", localStart: 10, localEnd: 20, sourceStart: 10, sourceEnd: 20 },
      { index: 1, src: "a", localStart: 50, localEnd: 55, sourceStart: 50, sourceEnd: 55 },
    ];
    expect(outputTimeAt(playback, 0, 12.5)).toBeCloseTo(2.5);
    expect(outputTimeAt(playback, 1, 51)).toBeCloseTo(11);
    expect(outputTimeAt(playback, 1, 40)).toBeCloseTo(10); // before the piece start: clamp
  });

  it("finds the subtitle line on screen", () => {
    const subs = [
      { id: 0, start: 0.2, end: 1.5, text: "kenapa kue" },
      { id: 1, start: 1.5, end: 3, text: "nya besar sekali" },
    ];
    expect(activeSubtitleAt(subs, 0.1)).toBeNull();
    expect(activeSubtitleAt(subs, 1.0)).toBe("kenapa kue");
    expect(activeSubtitleAt(subs, 1.5)).toBe("nya besar sekali");
    expect(activeSubtitleAt(subs, 3.2)).toBeNull();
    expect(activeSubtitleAt(null, 1)).toBeNull();
  });

  it("resolves the subtitle look from project style and clip override", () => {
    const s = resolveSubtitleOverlayStyle(
      { subtitle: { size: 96, color: "#FFFFFF", uppercase: true, position: { anchor: "bottom", offset_y: 420 } } },
      { subtitle: { color: "#FFE14D" } },
    );
    expect(s.enabled).toBe(true);
    expect(s.color).toBe("#FFE14D");
    expect(s.uppercase).toBe(true);
    expect(s.bottomPct).toBeCloseTo((420 / 1920) * 100, 3);
    expect(s.fontPct).toBeCloseTo((96 / 1920) * 100, 3);
    expect(resolveSubtitleOverlayStyle({ subtitle: { enabled: false } }, null).enabled).toBe(false);
  });

  it("labels layouts in Indonesian", () => {
    expect(layoutLabel("fit_blur")).toBe("Penuh + latar blur");
    expect(layoutLabel("face_crop")).toBe("Wajah");
    expect(layoutLabel("stack")).toBe("Tata letak khusus (pratinjau disederhanakan)");
  });

  it("builds whole-clip layouts for the Penuh and Wajah controls", () => {
    expect(wholeClipLayout("full", segs, 5.3)).toEqual([
      { start: 0, end: 5.3, layout: "fit_blur", params: {}, piece_index: 0, user_override: true },
    ]);
    expect(wholeClipLayout("face", segs, 5.3)).toEqual([
      { start: 0, end: 5.3, layout: "face_crop", params: { x: 0.6893, zoom: 1 }, piece_index: 0, user_override: true },
    ]);
    expect(wholeClipLayout("face", [], 4)[0].params).toEqual({ x: 0.5, zoom: 1 });
  });

  it("reads hook duration from clip override, then project, else 3", () => {
    expect(resolveHookOverlayStyle({ hook: { duration: 5 } }, { hook: { duration: "full" } }).durationSec).toBe("full");
    expect(resolveHookOverlayStyle({ hook: { duration: 5 } }, null).durationSec).toBe(5);
    expect(resolveHookOverlayStyle({ hook: { duration: -1 } }, null).durationSec).toBe(3);
    expect(resolveHookOverlayStyle(null, null).durationSec).toBe(3);
  });

  it("shows the hook only before its duration", () => {
    const s = resolveHookOverlayStyle(null, null);
    expect(hookVisibleAt(s, 2.9)).toBe(true);
    expect(hookVisibleAt(s, 3)).toBe(false);
    expect(hookVisibleAt({ ...s, durationSec: "full" }, 50)).toBe(true);
    expect(hookVisibleAt({ ...s, enabled: false }, 0)).toBe(false);
  });

  it("maps output time back to a piece and local time", () => {
    const pb = [
      { index: 0, src: "a", localStart: 10, localEnd: 20, sourceStart: 10, sourceEnd: 20 },
      { index: 1, src: "b", localStart: 100, localEnd: 105, sourceStart: 100, sourceEnd: 105 },
    ];
    expect(locateOutputTime(pb, 4)).toEqual({ index: 0, localTime: 14 });
    expect(locateOutputTime(pb, 12)).toEqual({ index: 1, localTime: 102 });
    expect(locateOutputTime(pb, -3)).toEqual({ index: 0, localTime: 10 });
    expect(locateOutputTime(pb, 99)).toEqual({ index: 1, localTime: 105 });
    expect(locateOutputTime([], 4)).toEqual({ index: 0, localTime: 0 });
  });

  it("previewStyleFromEffective maps middle anchor, box, and font without 6-35% clamp", () => {
    const out = previewStyleFromEffective({
      font_family: "Geist",
      subtitle: {
        enabled: true,
        mode: "highlight_word",
        size: 96,
        color: "#FFFFFF",
        outline_color: "#000000",
        outline_width: 6,
        highlight_color: "#FF0000",
        uppercase: true,
        position: { anchor: "middle", offset_y: 0 },
        box: { enabled: true, color: "#111111", opacity: 0.8, padding: 16 },
      },
      hook: {
        enabled: true,
        duration: 5,
        size: 96,
        color: "#FFFF00",
        outline_color: "#000000",
        outline_width: 7,
        position: { anchor: "top", offset_y: 960 },
        box: { enabled: false, color: "#000000", opacity: 0.65, padding: 14 },
      },
    });
    expect(out.fontFamily).toBe("Geist");
    expect(out.subtitle.anchor).toBe("center");
    expect(out.subtitle.highlightColor).toBe("#FF0000");
    expect(out.subtitle.box).toEqual({
      enabled: true,
      color: "#111111",
      opacity: 0.8,
      padding: 16,
      radius: 12,
      width: "text",
      filled: true,
      outlineWidth: 4,
    });
    expect(out.hook.topPct).toBeCloseTo(50);
    expect(out.hook.fontPct).toBeCloseTo(3.2);
  });

  it("resolveAssEmScale and assSizeToCqh scale by font ass_em_scale and fall back to 0.640", () => {
    const fonts = [
      { family: "Poppins Black", ass_em_scale: 0.568 },
      { family: "Montserrat ExtraBold", ass_em_scale: 0.64 },
    ];
    expect(resolveAssEmScale("Poppins Black", fonts)).toBe(0.568);
    expect(resolveAssEmScale("Unknown Font", fonts)).toBe(DEFAULT_ASS_EM_SCALE);
    expect(assSizeToCqh(100, 0.568)).toBeCloseTo((100 * 0.568 / 1920) * 100, 5);

    const out = previewStyleFromEffective(
      { font_family: "Poppins Black", hook: { size: 96 }, subtitle: { size: 104 } },
      fonts,
    );
    expect(out.emScale).toBe(0.568);
    expect(out.hook.fontPct).toBeCloseTo((96 * 0.568 / 1920) * 100, 5);
    expect(out.subtitle.fontPct).toBeCloseTo((104 * 0.568 / 1920) * 100, 5);
  });

  it("assLineHeightCqh equals ASS size / 1920 * 100 regardless of font ass_em_scale", () => {
    const fonts = [
      { family: "Montserrat ExtraBold", ass_em_scale: 0.64 },
      { family: "Anton", ass_em_scale: 0.577 },
    ];
    expect(assLineHeightCqh(96)).toBeCloseTo((96 / 1920) * 100, 5);
    expect(assLineHeightCqh(104)).toBeCloseTo((104 / 1920) * 100, 5);
    expect(assLineHeightCqh(52)).toBeCloseTo((52 / 1920) * 100, 5);

    const mont = previewStyleFromEffective(
      { font_family: "Montserrat ExtraBold", hook: { size: 96 }, subtitle: { size: 104 } },
      fonts,
    );
    const anton = previewStyleFromEffective(
      { font_family: "Anton", hook: { size: 96 }, subtitle: { size: 104 } },
      fonts,
    );
    expect(mont.hook.lineHeightPct).toBeCloseTo((96 / 1920) * 100, 5);
    expect(mont.subtitle.lineHeightPct).toBeCloseTo((104 / 1920) * 100, 5);
    expect(anton.hook.lineHeightPct).toBeCloseTo((96 / 1920) * 100, 5);
    expect(anton.subtitle.lineHeightPct).toBeCloseTo((104 / 1920) * 100, 5);
    expect(anton.hook.lineHeightPct).toBeCloseTo(anton.hook.fontPct / anton.emScale, 5);
  });
});
