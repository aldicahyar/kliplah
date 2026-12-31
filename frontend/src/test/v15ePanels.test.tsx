import { act, fireEvent, render, screen } from "@testing-library/react";
import { Profiler, useEffect, useMemo, useState } from "react";
import { describe, expect, it, vi } from "vitest";
import type { ClipWithStyleOut } from "../api/clips";
import { NO_COVER, NO_SOURCE_LABEL, soloGroup } from "./clipFixtures";
import { DEFAULT_AUDIO } from "../editor/audio/clipAudio";
import type { DocContext, EditDoc } from "../editor/doc";
import { createPlayheadStore } from "../editor/playheadStore";
import { PropertiesPanel } from "../editor/properties/PropertiesPanel";
import { StickerProps } from "../editor/properties/StickerProps";
import { ZoomProps } from "../editor/properties/ZoomProps";
import { MAX_KEYFRAMES } from "../editor/stickerKeyframes";
import type { ZoomEffect } from "../editor/videoEffects";
import type { Overlay } from "../lib/overlayEdit";
import { keywordControls } from "./keywordControls";

const renderCounts = vi.hoisted(() => ({
  labelProps: 0,
  stickerProps: 0,
  stickerMotionProps: 0,
}));

vi.mock("../editor/properties/LabelProps", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../editor/properties/LabelProps")>();
  return {
    ...actual,
    LabelProps: (props: Parameters<typeof actual.LabelProps>[0]) => {
      renderCounts.labelProps += 1;
      return actual.LabelProps(props);
    },
  };
});

vi.mock("../editor/properties/StickerProps", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../editor/properties/StickerProps")>();
  return {
    ...actual,
    StickerProps: (props: Parameters<typeof actual.StickerProps>[0]) => {
      renderCounts.stickerProps += 1;
      return actual.StickerProps(props);
    },
  };
});

vi.mock("../editor/properties/StickerMotionProps", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../editor/properties/StickerMotionProps")>();
  return {
    ...actual,
    StickerMotionProps: (props: Parameters<typeof actual.StickerMotionProps>[0]) => {
      renderCounts.stickerMotionProps += 1;
      return actual.StickerMotionProps(props);
    },
  };
});

function makeSticker(styleExtra: Record<string, unknown> = {}): Overlay {
  return {
    id: "stk-1",
    type: "sticker",
    start: 1.0,
    end: 5.0,
    x: 0.5,
    y: 0.5,
    rotation: 0,
    source: { kind: "emoji", emoji: "😀" },
    style: {
      size: 200,
      opacity: 1,
      animation: { in: "none", out: "none" },
      ...styleExtra,
    },
  };
}

const twoKfSticker = makeSticker({
  keyframes: [
    { t: 0.0, x: 0.2, y: 0.5, scale: 0.6, opacity: 1.0, ease: "easeInOutSine" },
    { t: 3.0, x: 0.8, y: 0.5, scale: 1.4, opacity: 0.4, ease: "linear" },
  ],
});

describe("V15e StickerProps & StickerMotionProps", () => {
  it("motion section disabled outside block with hint", () => {
    render(
      <StickerProps
        overlay={twoKfSticker}
        playhead={7.0}
        onSeek={vi.fn()}
        locked={false}
        dispatch={vi.fn()}
        preview={vi.fn()}
        commit={vi.fn()}
        onSelect={vi.fn()}
      />,
    );
    expect(screen.getByText("Pindahkan playhead ke dalam blok stiker.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Tambah keyframe" })).toBeDisabled();
    expect(screen.getByLabelText("Kurva")).toBeDisabled();
    expect(screen.getByRole("slider", { name: "Besar" })).toBeDisabled();
    expect(screen.getByRole("slider", { name: "Transp." })).toBeDisabled();
  });

  it("diamond button toggles keyframe and reflects state", () => {
    const dispatch = vi.fn();
    const { rerender } = render(
      <StickerProps
        overlay={twoKfSticker}
        playhead={2.5}
        onSeek={vi.fn()}
        locked={false}
        dispatch={dispatch}
        preview={vi.fn()}
        commit={vi.fn()}
        onSelect={vi.fn()}
      />,
    );
    const addBtn = screen.getByRole("button", { name: "Tambah keyframe" });
    expect(addBtn).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(addBtn);
    expect(dispatch).toHaveBeenCalledWith({ type: "addStickerKeyframe", id: "stk-1", at: 2.5 });

    dispatch.mockClear();
    rerender(
      <StickerProps
        overlay={twoKfSticker}
        playhead={1.0}
        onSeek={vi.fn()}
        locked={false}
        dispatch={dispatch}
        preview={vi.fn()}
        commit={vi.fn()}
        onSelect={vi.fn()}
      />,
    );
    const rmBtn = screen.getByRole("button", { name: "Hapus keyframe" });
    expect(rmBtn).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(rmBtn);
    expect(dispatch).toHaveBeenCalledWith({
      type: "removeStickerKeyframe",
      id: "stk-1",
      index: 0,
      at: 1.0,
    });
  });

  it("prev next jump to keyframes", () => {
    const onSeek = vi.fn();
    render(
      <StickerProps
        overlay={twoKfSticker}
        playhead={2.5}
        onSeek={onSeek}
        locked={false}
        dispatch={vi.fn()}
        preview={vi.fn()}
        commit={vi.fn()}
        onSelect={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Keyframe sebelumnya" }));
    expect(onSeek).toHaveBeenCalledWith(1.0);
    fireEvent.click(screen.getByRole("button", { name: "Keyframe berikutnya" }));
    expect(onSeek).toHaveBeenCalledWith(4.0);
  });

  it("curve disabled on last keyframe and enabled on earlier keyframe", () => {
    const dispatch = vi.fn();
    const { rerender } = render(
      <StickerProps
        overlay={twoKfSticker}
        playhead={4.0}
        onSeek={vi.fn()}
        locked={false}
        dispatch={dispatch}
        preview={vi.fn()}
        commit={vi.fn()}
        onSelect={vi.fn()}
      />,
    );
    expect(screen.getByLabelText("Kurva")).toBeDisabled();

    rerender(
      <StickerProps
        overlay={twoKfSticker}
        playhead={1.0}
        onSeek={vi.fn()}
        locked={false}
        dispatch={dispatch}
        preview={vi.fn()}
        commit={vi.fn()}
        onSelect={vi.fn()}
      />,
    );
    const sel = screen.getByLabelText("Kurva");
    expect(sel).not.toBeDisabled();
    fireEvent.change(sel, { target: { value: "linear" } });
    expect(dispatch).toHaveBeenCalledWith({
      type: "setStickerKeyframeEase",
      id: "stk-1",
      index: 0,
      ease: "linear",
    });
  });

  it("besar and transp shown only with keyframes and base labels renamed when keyframes exist", () => {
    const { rerender } = render(
      <StickerProps
        overlay={makeSticker()}
        playhead={2.0}
        onSeek={vi.fn()}
        locked={false}
        dispatch={vi.fn()}
        preview={vi.fn()}
        commit={vi.fn()}
        onSelect={vi.fn()}
      />,
    );
    expect(screen.queryByRole("slider", { name: "Besar" })).toBeNull();
    expect(screen.queryByRole("slider", { name: "Transp." })).toBeNull();
    expect(screen.getByRole("slider", { name: "Ukuran" })).toBeInTheDocument();
    expect(screen.getByRole("slider", { name: "Transparansi" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Hapus semua keyframe" })).toBeDisabled();

    rerender(
      <StickerProps
        overlay={twoKfSticker}
        playhead={2.0}
        onSeek={vi.fn()}
        locked={false}
        dispatch={vi.fn()}
        preview={vi.fn()}
        commit={vi.fn()}
        onSelect={vi.fn()}
      />,
    );
    expect(screen.getByRole("slider", { name: "Besar" })).toBeInTheDocument();
    expect(screen.getByRole("slider", { name: "Transp." })).toBeInTheDocument();
    expect(screen.getByRole("slider", { name: "Ukuran dasar" })).toBeInTheDocument();
    expect(screen.getByRole("slider", { name: "Transparansi dasar" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Hapus semua keyframe" })).not.toBeDisabled();
  });

  it("limit hint at 20", () => {
    const twenty = Array.from({ length: MAX_KEYFRAMES }, (_, i) => ({
      t: Number((i * 0.1).toFixed(3)),
      x: 0.5,
      y: 0.5,
      scale: 1,
      opacity: 1,
      ease: "easeInOutSine" as const,
    }));
    render(
      <StickerProps
        overlay={makeSticker({ keyframes: twenty })}
        playhead={4.5}
        onSeek={vi.fn()}
        locked={false}
        dispatch={vi.fn()}
        preview={vi.fn()}
        commit={vi.fn()}
        onSelect={vi.fn()}
      />,
    );
    expect(screen.getByText("Batas 20 keyframe per stiker")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Tambah keyframe" })).toBeDisabled();
  });

  it("one slider gesture one history entry and clears stale target after commit", () => {
    const preview = vi.fn();
    const commit = vi.fn();
    render(
      <StickerProps
        overlay={twoKfSticker}
        playhead={2.5}
        onSeek={vi.fn()}
        locked={false}
        dispatch={vi.fn()}
        preview={preview}
        commit={commit}
        onSelect={vi.fn()}
      />,
    );
    const slider = screen.getByRole("slider", { name: "Besar" });
    fireEvent.pointerDown(slider, { pointerId: 1 });
    fireEvent.change(slider, { target: { value: "120" } });
    fireEvent.change(slider, { target: { value: "180" } });
    fireEvent.change(slider, { target: { value: "200" } });
    expect(commit).not.toHaveBeenCalled();
    fireEvent.pointerUp(slider, { pointerId: 1 });
    expect(commit).toHaveBeenCalledTimes(1);
    expect(preview).toHaveBeenLastCalledWith({
      type: "setStickerKeyframe",
      id: "stk-1",
      at: 2.5,
      patch: { scale: 2 },
    });
  });

  it("prev/next jump uses PLAYHEAD_TOL_S so playhead 1.22 with keyframes at 1.20 and 0.50 jumps to 0.50", () => {
    const onSeek = vi.fn();
    const tolSticker: Overlay = {
      ...makeSticker({
        keyframes: [
          { t: 0.0, x: 0.2, y: 0.5, scale: 1, opacity: 1, ease: "linear" },
          { t: 0.7, x: 0.5, y: 0.5, scale: 1, opacity: 1, ease: "linear" },
          { t: 1.5, x: 0.8, y: 0.5, scale: 1, opacity: 1, ease: "linear" },
        ],
      }),
      start: 0.5,
      end: 3.0,
    };

    const { rerender } = render(
      <StickerProps
        overlay={tolSticker}
        playhead={1.22}
        onSeek={onSeek}
        locked={false}
        dispatch={vi.fn()}
        preview={vi.fn()}
        commit={vi.fn()}
        onSelect={vi.fn()}
      />,
    );
    expect(screen.getByRole("button", { name: "Hapus keyframe" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    fireEvent.click(screen.getByRole("button", { name: "Keyframe sebelumnya" }));
    expect(onSeek).toHaveBeenCalledWith(0.5);

    onSeek.mockClear();
    rerender(
      <StickerProps
        overlay={tolSticker}
        playhead={1.18}
        onSeek={onSeek}
        locked={false}
        dispatch={vi.fn()}
        preview={vi.fn()}
        commit={vi.fn()}
        onSelect={vi.fn()}
      />,
    );
    expect(screen.getByRole("button", { name: "Hapus keyframe" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    fireEvent.click(screen.getByRole("button", { name: "Keyframe berikutnya" }));
    expect(onSeek).toHaveBeenCalledWith(2.0);

    // Adjacent keyframes 1 frame apart (0.033s >= PLAYHEAD_TOL_S = 0.032333s) remain reachable.
    const oneFrameSticker: Overlay = {
      ...makeSticker({
        keyframes: [
          { t: 0.0, x: 0.2, y: 0.5, scale: 1, opacity: 1, ease: "linear" },
          { t: 0.033, x: 0.8, y: 0.5, scale: 1, opacity: 1, ease: "linear" },
        ],
      }),
      start: 1.2,
      end: 3.0,
    };
    onSeek.mockClear();
    rerender(
      <StickerProps
        overlay={oneFrameSticker}
        playhead={1.2}
        onSeek={onSeek}
        locked={false}
        dispatch={vi.fn()}
        preview={vi.fn()}
        commit={vi.fn()}
        onSelect={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Keyframe berikutnya" }));
    expect(onSeek).toHaveBeenCalledTimes(1);
    expect(onSeek.mock.calls[0][0]).toBeCloseTo(1.233, 6);
  });
});

function makeTestClip(): ClipWithStyleOut {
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
    pieces: [{ project_id: "proj-1", start: 0, end: 10 }],
    layout_segments: [],
    auto_layout_segments: null,
    style_override: {},
    style: null,
    overlays: [],
    hook_text: "Judul hook",
    hook_options: ["Judul hook"],
    subtitles: [],
    captions: {},
    status: "ready",
    needs_rerender: false,
    output_path: null,
    materials_status: "ready",
    materials_pieces: [{ project_id: "proj-1", start: 0, end: 10 }],
    created_at: "2026-12-01T00:00:00Z",
    updated_at: "2026-12-01T00:00:00Z",
    effective_style: {},
    materials_stale: false,
    ...NO_SOURCE_LABEL,
    ...NO_COVER,
    group: soloGroup("clip-1", "9:16", "ready"),
  };
}

function makeTestDoc(): EditDoc {
  return {
    aspect: "9:16",
    pieces: [{ project_id: "proj-1", start: 0, end: 10 }],
    hook_text: "Judul hook",
    hook_marks: [],
    effects: [],
    audio: DEFAULT_AUDIO,
    source_label_on: false,
    source_credit_on: false,
    cover: null,
    bumpers: null,
    subtitles: [],
    overlays: [
      {
        id: "lbl-1",
        type: "label",
        start: 1.0,
        end: 4.0,
        x: 0.5,
        y: 0.5,
        rotation: 0,
        text: "Label uji",
        style: { size: 48, color: "#FFFFFF" },
      },
      twoKfSticker,
    ],
    layout_segments: [],
    style: {},
  };
}

const testCtx: DocContext = {
  duration: 10,
  language: "id",
  boundaries: [],
  hasFacecam: false,
  autoLayout: null,
};

describe("V15e Item 7 PropertiesPanel playback re-render isolation", () => {
  it("PropertiesPanel does not re-render across 30 playback frames when label is selected, while StickerMotionProps updates from playheadStore", () => {
    const clip = makeTestClip();
    const doc = makeTestDoc();
    const labelSelection = { kind: "overlay", id: "lbl-1" } as const;
    const stickerSelection = { kind: "overlay", id: "stk-1" } as const;
    const noop = vi.fn();
    const trim = vi.fn().mockResolvedValue({ status: "ok" });
    const sentences: [] = [];

    let setOutTime: (t: number) => void = () => {};
    renderCounts.labelProps = 0;

    function LabelWrapper() {
      const [outTime, _setOutTime] = useState(0);
      setOutTime = _setOutTime;
      const playheadStore = useMemo(() => createPlayheadStore(0), []);
      useEffect(() => {
        playheadStore.set(outTime);
      }, [playheadStore, outTime]);
      return (
        <PropertiesPanel keywords={keywordControls(noop)}
          clip={clip}
          doc={doc}
          ctx={testCtx}
          playheadStore={playheadStore}
          onSeek={noop}
          locked={false}
          trimPending={false}
          selection={labelSelection}
          onSelect={noop}
          dispatch={noop}
          preview={noop}
          commit={noop}
          trim={trim}
          sentences={sentences}
          sourceDuration={10}
          onOpenStyle={noop}
        />
      );
    }

    const { unmount } = render(<LabelWrapper />);
    for (let frame = 1; frame <= 30; frame += 1) {
      act(() => {
        setOutTime(frame / 30);
      });
    }
    expect(renderCounts.labelProps).toBe(1);
    unmount();

    const stickerStore = createPlayheadStore(2.5);
    const listener = vi.fn();
    const unsubscribe = stickerStore.subscribe(listener);
    stickerStore.set(2.5);
    expect(listener).not.toHaveBeenCalled();
    unsubscribe();

    renderCounts.stickerProps = 0;
    renderCounts.stickerMotionProps = 0;
    let stickerProfilerCommits = 0;
    render(
      <Profiler
        id="properties-panel-sticker"
        onRender={() => {
          stickerProfilerCommits += 1;
        }}
      >
        <PropertiesPanel keywords={keywordControls(noop)}
          clip={clip}
          doc={doc}
          ctx={testCtx}
          playheadStore={stickerStore}
          onSeek={noop}
          locked={false}
          trimPending={false}
          selection={stickerSelection}
          onSelect={noop}
          dispatch={noop}
          preview={noop}
          commit={noop}
          trim={trim}
          sentences={sentences}
          sourceDuration={10}
          onOpenStyle={noop}
        />
      </Profiler>,
    );

    expect(renderCounts.stickerProps).toBe(1);
    expect(renderCounts.stickerMotionProps).toBe(1);
    expect(screen.getByText("00:02,50")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Tambah keyframe" })).toHaveAttribute(
      "aria-pressed",
      "false",
    );

    act(() => {
      stickerStore.set(1.0);
    });
    expect(screen.getByText("00:01,00")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Hapus keyframe" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(renderCounts.stickerProps).toBe(1);
    expect(renderCounts.stickerMotionProps).toBe(2);

    act(() => {
      stickerStore.set(4.0);
    });
    expect(screen.getByText("00:04,00")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Hapus keyframe" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(renderCounts.stickerProps).toBe(1);
    expect(renderCounts.stickerMotionProps).toBe(3);
    expect(stickerProfilerCommits).toBe(3);
  });
});

describe("V15e ZoomProps pan controls", () => {
  const baseZoom: ZoomEffect = {
    id: "z1",
    type: "zoom",
    start: 1.0,
    end: 4.0,
    scale: 1.3,
    x: 0.3,
    y: 0.5,
    motion: "smooth",
  };

  it("zoom pan toggle shows start and end fields and back to center resets both", () => {
    const dispatch = vi.fn();
    const { rerender } = render(
      <ZoomProps
        zoom={baseZoom}
        locked={false}
        dispatch={dispatch}
        preview={vi.fn()}
        commit={vi.fn()}
        onSelect={vi.fn()}
      />,
    );
    expect(screen.getByText("Pusat")).toBeInTheDocument();
    const toggle = screen.getByRole("checkbox", { name: "Geser pusat" });
    expect(toggle).not.toBeChecked();
    fireEvent.click(toggle);
    expect(dispatch).toHaveBeenCalledWith({ type: "setZoomPan", id: "z1", on: true });

    dispatch.mockClear();
    rerender(
      <ZoomProps
        zoom={{ ...baseZoom, end_x: 0.7, end_y: 0.6 }}
        locked={false}
        dispatch={dispatch}
        preview={vi.fn()}
        commit={vi.fn()}
        onSelect={vi.fn()}
      />,
    );
    expect(screen.getByText("Pusat awal")).toBeInTheDocument();
    expect(screen.getByText("Pusat akhir")).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Pusat akhir x" })).toHaveValue("0,70");
    fireEvent.click(screen.getByRole("button", { name: "Kembali ke tengah" }));
    expect(dispatch).toHaveBeenCalledWith({
      type: "updateZoom",
      id: "z1",
      patch: { x: 0.5, y: 0.5, end_x: 0.5, end_y: 0.5 },
    });
  });
});
