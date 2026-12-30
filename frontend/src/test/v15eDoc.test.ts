import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import type { ClipWithStyleOut } from "../api/clips";
import { diffDocToPatch, docFromClip, reduceDoc, type DocContext } from "../editor/doc";
import { keyframeState, readStickerKeyframes } from "../editor/stickerKeyframes";
import { useEditorDoc } from "../editor/useEditorDoc";
import { zoomCenter } from "../editor/videoEffects";
import { NO_COVER, NO_SOURCE_LABEL, soloGroup } from "./clipFixtures";

function makeClip(overrides: Partial<ClipWithStyleOut> = {}): ClipWithStyleOut {
  return {
    id: "clip-1",
    project_id: "proj-1",
    kind: "single",
    aspect: "9:16",
    origin: "ai",
    rank: 1,
    score: 80,
    llm_score: 80,
    heatmap_bonus: 0,
    signal_bonus: 0,
    category: "insight",
    reason: "r",
    pieces: [{ project_id: "proj-1", start: 10, end: 25 }],
    layout_segments: [
      { start: 0, end: 15, layout: "fit_blur", params: {}, piece_index: 0, user_override: false },
    ],
    auto_layout_segments: null,
    style_override: {},
    style: null,
    overlays: [],
    effects: [],
    hook_text: "Hook awal",
    hook_options: ["Hook awal"],
    subtitles: [],
    captions: {},
    status: "ready",
    needs_rerender: false,
    output_path: null,
    materials_status: "ready",
    created_at: "2026-12-01T00:00:00Z",
    updated_at: "2026-12-01T00:00:00Z",
    effective_style: { font: { family: "Poppins" }, hook: { enabled: true }, subtitle: { size: 56 } },
    materials_stale: false,
    ...NO_SOURCE_LABEL,
    ...NO_COVER,
    group: soloGroup("clip-1", "9:16", "ready"),
    ...overrides,
  };
}

const ctx: DocContext = {
  duration: 15,
  language: "id",
  boundaries: [],
  hasFacecam: false,
  autoLayout: null,
};

const kfSticker = {
  id: "s1",
  type: "sticker" as const,
  start: 2.0,
  end: 6.0,
  x: 0.5,
  y: 0.5,
  rotation: 0,
  source: { kind: "emoji" as const, emoji: "😀" },
  style: {
    size: 180,
    opacity: 1,
    animation: null,
    keyframes: [
      { t: 0.0, x: 0.2, y: 0.5, scale: 0.8, opacity: 1.0, ease: "linear" as const },
      { t: 4.0, x: 0.8, y: 0.5, scale: 1.4, opacity: 0.4, ease: "easeInOutSine" as const },
    ],
  },
};

const panZoom = {
  id: "z1",
  type: "zoom" as const,
  start: 1.0,
  end: 5.0,
  scale: 1.4,
  x: 0.3,
  y: 0.5,
  end_x: 0.7,
  end_y: 0.5,
  motion: "smooth" as const,
};

describe("V15e doc & reducer actions", () => {
  it("drag without keyframes changes base only", () => {
    const plain = {
      id: "s-plain",
      type: "sticker" as const,
      start: 1,
      end: 4,
      x: 0.5,
      y: 0.5,
      rotation: 0,
      source: { kind: "emoji" as const, emoji: "😀" },
      style: { size: 160, opacity: 1, animation: null },
    };
    const doc = docFromClip(makeClip({ overlays: [plain] }));
    const next = reduceDoc(doc, { type: "updateOverlay", id: "s-plain", patch: { x: 0.3, y: 0.7 } }, ctx);
    expect(next.overlays[0].x).toBe(0.3);
    expect(next.overlays[0].y).toBe(0.7);
    expect("keyframes" in next.overlays[0].style).toBe(false);
  });

  it("left trim keeps absolute keyframe times and right trim keeps t", () => {
    const doc = docFromClip(makeClip({ overlays: [kfSticker] }));
    const leftTrimmed = reduceDoc(doc, { type: "updateOverlay", id: "s1", patch: { start: 3.0 } }, ctx);
    const leftKfs = readStickerKeyframes(leftTrimmed.overlays[0]);
    expect(leftKfs.map((k) => k.t)).toEqual([-1.0, 3.0]);
    expect(leftTrimmed.overlays[0].start + leftKfs[0].t).toBe(2.0);
    expect(leftTrimmed.overlays[0].start + leftKfs[1].t).toBe(6.0);

    const rightTrimmed = reduceDoc(doc, { type: "updateOverlay", id: "s1", patch: { end: 5.0 } }, ctx);
    expect(readStickerKeyframes(rightTrimmed.overlays[0]).map((k) => k.t)).toEqual([0.0, 4.0]);
  });

  it("left trim clamps shifted keyframe t to table bounds (-3600..3600)", () => {
    const nearMin = {
      ...kfSticker,
      start: 2.0,
      end: 6.0,
      style: {
        ...kfSticker.style,
        keyframes: [
          { t: -3599.5, x: 0.2, y: 0.5, scale: 1.0, opacity: 1.0, ease: "linear" as const },
          { t: 1.0, x: 0.8, y: 0.5, scale: 1.0, opacity: 1.0, ease: "linear" as const },
        ],
      },
    };
    const docMin = docFromClip(makeClip({ overlays: [nearMin] }));
    const trimmedMin = reduceDoc(docMin, { type: "updateOverlay", id: "s1", patch: { start: 4.0 } }, ctx);
    expect(readStickerKeyframes(trimmedMin.overlays[0]).map((k) => k.t)).toEqual([-3600, -1.0]);

    const nearMax = {
      ...kfSticker,
      start: 4.0,
      end: 8.0,
      style: {
        ...kfSticker.style,
        keyframes: [
          { t: 0.0, x: 0.2, y: 0.5, scale: 1.0, opacity: 1.0, ease: "linear" as const },
          { t: 3599.5, x: 0.8, y: 0.5, scale: 1.0, opacity: 1.0, ease: "linear" as const },
        ],
      },
    };
    const docMax = docFromClip(makeClip({ overlays: [nearMax] }));
    const trimmedMax = reduceDoc(docMax, { type: "updateOverlay", id: "s1", patch: { start: 2.0 } }, ctx);
    expect(readStickerKeyframes(trimmedMax.overlays[0]).map((k) => k.t)).toEqual([2.0, 3600]);
  });

  it("split continues motion seamlessly and duplicate copies keyframes", () => {
    const doc = docFromClip(makeClip({ overlays: [kfSticker] }));
    const split = reduceDoc(doc, { type: "splitOverlayAt", id: "s1", t: 4.0, newId: "s2" }, ctx);
    expect(split.overlays).toHaveLength(2);
    const [left, right] = split.overlays;
    const leftState = keyframeState(readStickerKeyframes(left), 4.0 - left.start);
    const rightState = keyframeState(readStickerKeyframes(right), 0);
    expect(rightState.x).toBeCloseTo(leftState.x, 6);
    expect(rightState.scale).toBeCloseTo(leftState.scale, 6);
    expect(rightState.opacity).toBeCloseTo(leftState.opacity, 6);

    const dup = reduceDoc(doc, { type: "duplicateOverlay", id: "s1", newId: "s-dup", start: 7.0 }, ctx);
    expect(readStickerKeyframes(dup.overlays[1])).toEqual(readStickerKeyframes(kfSticker));
  });

  it("split panned zoom splits A-c-B in reducer", () => {
    const doc = docFromClip(makeClip({ effects: [panZoom] }));
    const [midX, midY] = zoomCenter(panZoom, 3.0);
    const split = reduceDoc(doc, { type: "splitZoomAt", id: "z1", t: 3.0, newId: "z2" }, ctx);
    expect(split.effects).toHaveLength(2);
    expect(split.effects[0].end_x).toBeCloseTo(midX, 4);
    expect(split.effects[0].end_y).toBeCloseTo(midY, 4);
    expect(split.effects[1].x).toBeCloseTo(midX, 4);
    expect(split.effects[1].y).toBeCloseTo(midY, 4);
    expect(split.effects[1].end_x).toBe(0.7);
  });

  it("opening a panned clip and editing hook keeps pan and keyframes", () => {
    const clip = makeClip({ overlays: [kfSticker], effects: [panZoom] });
    const base = docFromClip(clip);
    expect(base.effects[0].end_x).toBe(0.7);
    expect(base.effects[0].end_y).toBe(0.5);
    expect(readStickerKeyframes(base.overlays[0])).toHaveLength(2);

    const edited = reduceDoc(base, { type: "setHookText", text: "Hook baru" }, ctx);
    const patch = diffDocToPatch(base, edited);
    expect(patch).toEqual({ hook_text: "Hook baru" });
    expect(edited.effects[0].end_x).toBe(0.7);
    expect(readStickerKeyframes(edited.overlays[0])).toHaveLength(2);
  });

  it("clip trim then undo restores keyframes", async () => {
    const initialClip = makeClip({
      pieces: [{ project_id: "proj-1", start: 10, end: 25 }],
      overlays: [kfSticker],
    });
    const trimmedClip = makeClip({
      pieces: [{ project_id: "proj-1", start: 12.4, end: 25 }],
      layout_segments: [
        { start: 0, end: 12.6, layout: "fit_blur", params: {}, piece_index: 0, user_override: false },
      ],
      overlays: [
        {
          ...kfSticker,
          start: 0.0,
          end: 3.6,
          style: {
            ...kfSticker.style,
            keyframes: [
              { t: -0.4, x: 0.2, y: 0.5, scale: 0.8, opacity: 1.0, ease: "linear" },
              { t: 3.6, x: 0.8, y: 0.5, scale: 1.4, opacity: 0.4, ease: "easeInOutSine" },
            ],
          },
        },
      ],
    });

    const sentPatches: Array<Record<string, unknown>> = [];
    const origFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === "PATCH") {
        const body = JSON.parse(String(init.body ?? "{}")) as Record<string, unknown>;
        sentPatches.push(body);
        if (Array.isArray(body.pieces) && (body.pieces[0] as { start: number }).start === 12.4) {
          return new Response(JSON.stringify(trimmedClip), { status: 200 });
        }
        return new Response(JSON.stringify(initialClip), { status: 200 });
      }
      if (url.includes("/transcript")) {
        return new Response(JSON.stringify({ language: "id", duration: 60, sentences: [] }), { status: 200 });
      }
      return new Response(JSON.stringify(initialClip), { status: 200 });
    });

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: { children: ReactNode }) =>
      createElement(QueryClientProvider, { client: qc }, children);
    try {
      const { result } = renderHook(
        () => useEditorDoc("clip-1", { language: "id", hasFacecam: false }),
        { wrapper },
      );
      const requireDoc = () => {
        if (!result.current.doc) {
          throw new Error("Expected editor doc to be loaded");
        }
        return result.current.doc;
      };
      await waitFor(() => expect(result.current.doc).not.toBeNull());
      expect(readStickerKeyframes(requireDoc().overlays[0]).map((k) => k.t)).toEqual([0.0, 4.0]);

      await act(async () => {
        const res = await result.current.trim([{ project_id: "proj-1", start: 12.4, end: 25 }]);
        expect(res.status).toBe("ok");
      });
      expect(readStickerKeyframes(requireDoc().overlays[0]).map((k) => k.t)).toEqual([-0.4, 3.6]);

      act(() => {
        result.current.undo();
      });
      expect(readStickerKeyframes(requireDoc().overlays[0]).map((k) => k.t)).toEqual([0.0, 4.0]);
      expect(sentPatches.some((p) => Array.isArray(p.pieces))).toBe(true);
    } finally {
      globalThis.fetch = origFetch;
      qc.clear();
    }
  });
});
