import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { DEFAULT_AUDIO } from "../editor/audio/clipAudio";
import type { DocContext, EditDoc } from "../editor/doc";
import { EditorStage } from "../editor/stage/EditorStage";
import { TextBoxLayer } from "../editor/stage/TextBoxLayer";
import { hookTextStyle, subtitleTextStyle } from "../editor/stage/textOverlayStyle";
import { textBoxRects } from "../editor/textBox";
import { previewStyleFromEffective } from "../lib/clipPreview";
import type { UseClipPlaybackResult } from "../lib/useClipPlayback";

function makePlayback(outTime: number): UseClipPlaybackResult {
  return {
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
    videoAspect: 16 / 9,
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

describe("TextBoxLayer and boxed stage preview", () => {
  it("TextBoxLayer draws one path for two overlapping rows", () => {
    const rects = textBoxRects(
      [
        { text: "baris satu", size: 104, centerY: 1344 },
        { text: "dua panjang sekali", size: 104, centerY: 1448 },
      ],
      "Montserrat ExtraBold",
      20,
      "text",
    );
    const { container } = render(
      <TextBoxLayer
        rects={rects}
        box={{
          enabled: true,
          color: "#000000",
          opacity: 0.55,
          padding: 20,
          radius: 16,
          width: "text",
          filled: true,
          outlineWidth: 4,
        }}
      />,
    );
    const svg = container.querySelector("svg");
    expect(svg).not.toBeNull();
    expect(svg?.getAttribute("viewBox")).toBe("0 0 1080 1920");
    expect(svg?.getAttribute("aria-hidden")).toBe("true");
    const paths = container.querySelectorAll("path");
    expect(paths).toHaveLength(1);
    expect(paths[0].getAttribute("fill-opacity")).toBe("0.55");
    expect(paths[0].getAttribute("d")).toContain("C ");
  });

  it("filled box hides preview text outline while outline-only ring keeps it", () => {
    const filled = previewStyleFromEffective({
      font_family: "Montserrat ExtraBold",
      subtitle: {
        outline_width: 8,
        box: { enabled: true, filled: true, color: "#000000", opacity: 0.6, radius: 12 },
      },
      hook: {
        outline_width: 7,
        box: { enabled: true, filled: true, color: "#FFD21F", opacity: 1.0, radius: 24 },
      },
    });
    expect(filled.subtitle.outlineWidthPx).toBe(0);
    expect(filled.hook.outlineWidthPx).toBe(0);
    expect(subtitleTextStyle(filled).textShadow).toBeUndefined();
    expect(hookTextStyle(filled.hook, filled.fontFamily).textShadow).toBeUndefined();
    expect(subtitleTextStyle(filled).backgroundColor).toBeUndefined();

    const ring = previewStyleFromEffective({
      font_family: "Montserrat ExtraBold",
      subtitle: {
        outline_width: 6,
        box: { enabled: true, filled: false, outline_width: 6, color: "#FFD21F", opacity: 1.0, radius: 60 },
      },
    });
    expect(ring.subtitle.outlineWidthPx).toBeGreaterThan(0);
    expect(subtitleTextStyle(ring).textShadow).toBeTruthy();
  });

  it("boxed subtitle renders explicit rows with SVG box and no CSS background-color", () => {
    const doc: EditDoc = {
      pieces: [{ project_id: "p1", start: 0, end: 10 }],
      hook_text: "Hook Bulat",
      subtitles: [
        {
          id: 1,
          start: 0.5,
          end: 3.0,
          text: "satu dua tiga empat lima enam",
          edited: true,
          words: [],
        },
      ],
      overlays: [],
      effects: [],
      audio: DEFAULT_AUDIO,
      layout_segments: [{ start: 0, end: 10, layout: "fit_blur", params: {}, piece_index: 0, user_override: false }],
      style: {
        font_family: "Montserrat ExtraBold",
        subtitle: {
          enabled: true,
          mode: "line",
          size: 104,
          color: "#FFFFFF",
          outline_width: 8,
          box: { enabled: true, color: "#000000", opacity: 0.55, padding: 16, radius: 16, width: "text", filled: true, outline_width: 4 },
          position: { anchor: "bottom", offset_y: 420 },
          animation: { mode: "none", type: "pop" },
        },
        hook: {
          enabled: true,
          duration: 3.0,
          size: 96,
          color: "#1C1D14",
          outline_width: 0,
          box: { enabled: true, color: "#FFD21F", opacity: 1.0, padding: 16, radius: 24, width: "text", filled: true, outline_width: 4 },
          position: { anchor: "top", offset_y: 260 },
          animation: { in: "none", out: "none" },
        },
      },
    };
    const ctx: DocContext = { duration: 10, language: "id", boundaries: [0, 10], hasFacecam: false, autoLayout: null };
    const { container } = render(
      <EditorStage
        clipId="c1"
        doc={doc}
        ctx={ctx}
        playback={makePlayback(1.0)}
        fonts={[]}
        selection={null}
        onSelect={() => {}}
        dispatch={() => {}}
        preview={() => {}}
        commit={() => {}}
        cancel={() => {}}
        locked={false}
        trimPending={false}
        safeArea={false}
        onToggleSafeArea={() => {}}
      />,
    );
    const subEl = container.querySelector(".clip-subtitle-overlay") as HTMLElement;
    expect(subEl).not.toBeNull();
    expect(subEl.style.backgroundColor).toBe("");
    const rows = subEl.querySelectorAll("[data-boxed-row]");
    expect(rows).toHaveLength(2);
    expect(rows[0].textContent).toBe("satu dua tiga empat");
    expect(rows[1].textContent).toBe("lima enam");

    const boxPaths = container.querySelectorAll("svg.editor-text-box-layer path");
    expect(boxPaths.length).toBeGreaterThanOrEqual(2);
  });

  it("labelBoxRotates keeps the SVG box inside the rotated label element", () => {
    const doc: EditDoc = {
      pieces: [{ project_id: "p1", start: 0, end: 10 }],
      hook_text: "",
      subtitles: [],
      overlays: [
        {
          id: "lbl-rot",
          type: "label",
          start: 0,
          end: 5,
          x: 0.5,
          y: 0.4,
          rotation: 30,
          text: "Label Putar",
          style: { box: { enabled: true, color: "#FFD21F", opacity: 0.85, padding: 16, radius: 20 } },
        },
      ],
      effects: [],
      audio: DEFAULT_AUDIO,
      layout_segments: [{ start: 0, end: 10, layout: "fit_blur", params: {}, piece_index: 0, user_override: false }],
      style: { font_family: "Montserrat ExtraBold", subtitle: { enabled: false }, hook: { enabled: false } },
    };
    const ctx: DocContext = { duration: 10, language: "id", boundaries: [0, 10], hasFacecam: false, autoLayout: null };
    const { container } = render(
      <EditorStage
        doc={doc}
        ctx={ctx}
        playback={makePlayback(1.0)}
        fonts={[]}
        selection={null}
        onSelect={() => {}}
        dispatch={() => {}}
        preview={() => {}}
        commit={() => {}}
        cancel={() => {}}
        locked={false}
        trimPending={false}
        safeArea={false}
        onToggleSafeArea={() => {}}
      />,
    );
    const labelEl = container.querySelector(".clip-label-overlay") as HTMLElement;
    expect(labelEl).not.toBeNull();
    expect(labelEl.style.transform).toContain("rotate(-30deg)");
    const boxPath = labelEl.querySelector("svg.editor-text-box-layer path");
    expect(boxPath).not.toBeNull();
    expect(boxPath?.getAttribute("fill-opacity")).toBe("0.85");
    expect(boxPath?.getAttribute("d")).toContain("C ");
  });
});
