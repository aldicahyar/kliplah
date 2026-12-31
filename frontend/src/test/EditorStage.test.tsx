import { act, fireEvent, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { renderWithQuery as render } from "./renderWithQuery";
import { DEFAULT_AUDIO } from "../editor/audio/clipAudio";
import { CanvasProvider } from "../editor/CanvasContext";
import { canvasFor } from "../editor/canvas";
import type { DocContext, EditDoc } from "../editor/doc";
import { EditorStage } from "../editor/stage/EditorStage";
import type { UseClipPlaybackResult } from "../lib/useClipPlayback";

function makeDoc(overrides: Partial<EditDoc> = {}): EditDoc {
  return {
    aspect: "9:16",
    pieces: [{ project_id: "proj-1", start: 0, end: 15 }],
    hook_text: "Judul hook aktif",
    hook_marks: [],
    subtitles: [
      { id: 1, start: 1, end: 4, text: "Subtitel aktif sekarang" },
    ],
    overlays: [
      {
        id: "lbl-1",
        type: "label",
        start: 1,
        end: 5,
        x: 0.5,
        y: 0.35,
        rotation: 0,
        text: "Label aktif",
        style: { size: 48, color: "#FFFFFF" },
      },
    ],
    effects: [],
    audio: DEFAULT_AUDIO,
    source_label_on: false,
    source_credit_on: false,
    cover: null,
    bumpers: null,
    layout_segments: [
      {
        start: 0,
        end: 15,
        layout: "fit_blur",
        params: { y: 0, scale: 1 },
        piece_index: 0,
        user_override: true,
      },
    ],
    style: {
      font: { family: "Poppins" },
      hook: { enabled: true, duration: 5, size: 64, color: "#FFFFFF" },
      subtitle: { enabled: true, size: 56, color: "#FFFFFF", speaker_emoji: false },
      logo: {
        enabled: true,
        asset_id: "logo-1",
        url: "/api/assets/logo-1",
        anchor: "top-right",
        size: 160,
        opacity: 0.9,
      },
    },
    ...overrides,
  };
}

const defaultCtx: DocContext = {
  duration: 15,
  language: "id",
  boundaries: [],
  hasFacecam: true,
  autoLayout: null,
};

function makePlayback(overrides: Partial<UseClipPlaybackResult> = {}): UseClipPlaybackResult {
  return {
    sourceSize: null,
    videoRef: { current: null },
    blurCanvasRef: { current: null },
    segments: [
      {
        index: 0,
        src: "/api/projects/proj-1/proxy",
        localStart: 0,
        localEnd: 15,
        sourceStart: 0,
        sourceEnd: 15,
      },
    ],
    activeSegment: {
      index: 0,
      src: "/api/projects/proj-1/proxy",
      localStart: 0,
      localEnd: 15,
      sourceStart: 0,
      sourceEnd: 15,
    },
    segmentIndex: 0,
    outTime: 2.5,
    duration: 15,
    playing: false,
    isEnded: false,
    looping: false,
    setLooping: vi.fn(),
    mediaError: null,
    prefs: { volume: 1, muted: false, rate: 1 },
    updatePrefs: vi.fn(),
    play: vi.fn(),
    pause: vi.fn(),
    toggle: vi.fn(),
    seek: vi.fn(),
    seekBy: vi.fn(),
    stepFrame: vi.fn(),
    replay: vi.fn(),
    videoProps: {
      src: "/api/projects/proj-1/proxy",
      onLoadedMetadata: vi.fn(),
      onTimeUpdate: vi.fn(),
      onError: vi.fn(),
    },
    ...overrides,
  };
}

describe("editor/EditorStage", () => {
  it("hook and label boxes sit on the moving text while animating and on the group while editing", () => {
    const box = { enabled: true, color: "#112233", opacity: 0.5, padding: 20 };
    const animation = { in: "pop", out: "none" };
    const base = makeDoc();
    const doc = makeDoc({
      style: { ...base.style, hook: { enabled: true, duration: 5, size: 64, box, animation } },
      overlays: [{ ...base.overlays[0], style: { size: 48, box, animation } }],
    });
    render(
      <EditorStage
        doc={doc}
        ctx={defaultCtx}
        playback={makePlayback({ outTime: 2.5 })}
        selection={{ kind: "hook" }}
        onSelect={vi.fn()}
        safeArea={false}
        onToggleSafeArea={vi.fn()}
        dispatch={vi.fn()}
      />,
    );
    for (const [name] of [
      ["Hook: Judul hook aktif", "Judul hook aktif"],
      ["Label: Label aktif", "Label aktif"],
    ]) {
      const group = screen.getByRole("group", { name });
      expect(group.style.backgroundColor).toBe("");
      const animInner = group.querySelector(".editor-anim-inner") as HTMLElement;
      expect(animInner.querySelector("svg.editor-text-box-layer path")?.getAttribute("fill-opacity")).toBe("0.5");
      fireEvent.doubleClick(group);
      expect(group.querySelector("svg.editor-text-box-layer path")?.getAttribute("fill-opacity")).toBe("0.5");
      fireEvent.keyDown(screen.getByRole("textbox"), { key: "Escape" });
    }
  });

  it("renders hook, active subtitle, active label, logo, and active layout simultaneously", () => {
    const { container } = render(
      <EditorStage
        doc={makeDoc()}
        ctx={defaultCtx}
        playback={makePlayback({ outTime: 2.5 })}
        selection={null}
        onSelect={vi.fn()}
        safeArea={false}
        onToggleSafeArea={vi.fn()}
      />,
    );

    expect(screen.getByText("Judul hook aktif")).toBeInTheDocument();
    expect(screen.getByText("Subtitel aktif sekarang")).toBeInTheDocument();
    expect(screen.getByText("Label aktif")).toBeInTheDocument();
    expect(container.querySelector(".editor-stage-logo")).not.toBeNull();
    expect(container.querySelector("[data-layout='fit_blur']")).not.toBeNull();
    expect(screen.queryByText("Panah dan emoji terlihat setelah render")).toBeNull();
  });

  it("renders legacy arrow as SVG and legacy emoji as img without old placeholder note", () => {
    const doc = makeDoc({
      overlays: [
        {
          id: "arr-1",
          type: "arrow",
          start: 1,
          end: 5,
          x: 0.3,
          y: 0.4,
          rotation: 0,
          style: { size: 48 },
        },
        {
          id: "emo-1",
          type: "emoji",
          start: 1,
          end: 5,
          x: 0.7,
          y: 0.4,
          rotation: 15,
          emoji: "🔥",
          style: { size: 64 },
        },
      ],
    });
    const { container } = render(
      <EditorStage
        doc={doc}
        ctx={defaultCtx}
        playback={makePlayback({ outTime: 2.5 })}
        selection={null}
        onSelect={vi.fn()}
        safeArea={false}
        onToggleSafeArea={vi.fn()}
      />,
    );

    expect(container.querySelector('[data-stage-key="overlay:arr-1"] svg path')).not.toBeNull();
    const emoImg = container.querySelector('[data-stage-key="overlay:emo-1"] img') as HTMLImageElement | null;
    expect(emoImg).not.toBeNull();
    expect(emoImg?.getAttribute("src")).toBe("/api/system/emoji/1f525.png");
    expect(screen.queryByText("Panah dan emoji terlihat setelah render")).toBeNull();
  });

  it("shows speaker_emoji note when enabled in subtitle style", () => {
    const doc = makeDoc();
    (doc.style.subtitle as Record<string, unknown>).speaker_emoji = true;
    render(
      <EditorStage
        doc={doc}
        ctx={defaultCtx}
        playback={makePlayback({ outTime: 2.5 })}
        selection={null}
        onSelect={vi.fn()}
        safeArea={false}
        onToggleSafeArea={vi.fn()}
      />,
    );
    expect(screen.getByText("Emoji pembicara terlihat setelah render")).toBeInTheDocument();
  });

  it("shows facecam note when active layout is facecam", () => {
    const doc = makeDoc({
      layout_segments: [
        {
          start: 0,
          end: 15,
          layout: "facecam_gameplay",
          params: { split: 0.34, game_x: 0.5 },
          piece_index: 0,
          user_override: true,
        },
      ],
    });
    render(
      <EditorStage
        doc={doc}
        ctx={defaultCtx}
        playback={makePlayback({ outTime: 2.5 })}
        selection={null}
        onSelect={vi.fn()}
        safeArea={false}
        onToggleSafeArea={vi.fn()}
      />,
    );
    expect(
      screen.getByText("Pratinjau kira-kira; susunan facecam terlihat setelah render"),
    ).toBeInTheDocument();
  });

  it("wires transport controls (start, -1 frame, play/pause, +1 frame) and formats time mm:ss,cc / mm:ss,cc", () => {
    const playback = makePlayback({ outTime: 2.5, duration: 15, playing: false });
    const onToggleSafeArea = vi.fn();
    const { rerender } = render(
      <EditorStage
        doc={makeDoc()}
        ctx={defaultCtx}
        playback={playback}
        selection={null}
        onSelect={vi.fn()}
        safeArea={false}
        onToggleSafeArea={onToggleSafeArea}
      />,
    );

    expect(screen.getByText("00:02,50 / 00:15,00")).toBeInTheDocument();

    for (const label of ["Ke awal", "Mundur 1 bingkai", "Putar", "Maju 1 bingkai"]) {
      const btn = screen.getByRole("button", { name: label });
      expect(btn).toHaveClass("editor-icon-btn");
      expect(btn).toHaveAttribute("title", label);
      expect(btn.textContent?.trim()).toBe("");
      const svg = btn.querySelector("svg");
      expect(svg).not.toBeNull();
      expect(svg).toHaveAttribute("aria-hidden", "true");
    }

    const playBtn = screen.getByRole("button", { name: "Putar" });
    expect(playBtn).not.toHaveAttribute("aria-pressed");

    const safeAreaBtn = screen.getByRole("button", { name: "Area aman" });
    expect(safeAreaBtn.textContent?.trim()).toBe("Area aman");
    expect(safeAreaBtn.querySelector("svg")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Ke awal" }));
    expect(playback.seek).toHaveBeenCalledWith(0);

    fireEvent.click(screen.getByRole("button", { name: "Mundur 1 bingkai" }));
    expect(playback.stepFrame).toHaveBeenCalledWith(-1);

    fireEvent.click(playBtn);
    expect(playback.toggle).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "Maju 1 bingkai" }));
    expect(playback.stepFrame).toHaveBeenCalledWith(1);

    rerender(
      <EditorStage
        doc={makeDoc()}
        ctx={defaultCtx}
        playback={makePlayback({ outTime: 2.5, duration: 15, playing: true })}
        selection={null}
        onSelect={vi.fn()}
        safeArea={false}
        onToggleSafeArea={onToggleSafeArea}
      />,
    );

    const pauseBtn = screen.getByRole("button", { name: "Jeda" });
    expect(pauseBtn).toHaveAttribute("title", "Jeda");
    expect(pauseBtn.textContent?.trim()).toBe("");
    expect(pauseBtn).not.toHaveAttribute("aria-pressed");
    expect(pauseBtn.querySelector("svg")).toHaveAttribute("aria-hidden", "true");
  });

  it("renders the 9:16 safe area guide lines when toggled on", () => {
    const onToggle = vi.fn();
    const { container } = render(
      <EditorStage
        doc={makeDoc()}
        ctx={defaultCtx}
        playback={makePlayback()}
        selection={null}
        onSelect={vi.fn()}
        safeArea={true}
        onToggleSafeArea={onToggle}
      />,
    );

    const safeBox = container.querySelector(".editor-safe-area") as HTMLElement | null;
    expect(safeBox).not.toBeNull();
    expect(safeBox?.style.top).toBe("8%");
    expect(safeBox?.style.bottom).toBe("20%");
    expect(safeBox?.style.right).toBe("12%");

    fireEvent.click(screen.getByRole("button", { name: /Area aman/i }));
    expect(onToggle).toHaveBeenCalledTimes(1);
  });

  it("wraps hook text with wrapText and scales font sizes by ass_em_scale", () => {
    const doc = makeDoc({
      hook_text: "Bazar Jakarta 2: lebih masif dan brutal",
      style: {
        font_family: "Poppins Black",
        hook: { enabled: true, duration: 5, size: 96, color: "#FFFFFF" },
        subtitle: { enabled: true, size: 104, color: "#FFFFFF" },
      },
    });
    const fonts = [
      {
        family: "Poppins Black",
        file: "Poppins-Black.ttf",
        file_url: "/api/system/fonts/Poppins-Black.ttf",
        ass_em_scale: 0.568,
      },
    ];
    const { container } = render(
      <EditorStage
        doc={doc}
        ctx={defaultCtx}
        playback={makePlayback({ outTime: 2.5 })}
        fonts={fonts}
        selection={null}
        onSelect={vi.fn()}
        safeArea={false}
        onToggleSafeArea={vi.fn()}
      />,
    );

    const hookEl = container.querySelector(".clip-hook-overlay") as HTMLElement;
    expect(hookEl.textContent).toBe("Bazar Jakarta 2:\nlebih masif dan\nbrutal");
    expect(hookEl.style.whiteSpace).toBe("pre-line");
    expect(hookEl.style.maxWidth).toBe("none");

    const subEl = container.querySelector(".clip-subtitle-overlay") as HTMLElement;
    expect(subEl.style.textWrap).toBe("balance");
    expect(subEl.style.left).toMatch(/^5\.55/);
  });

  it("sets line-height to ASS size / 1920 * 100 cqh on hook, subtitle, and label for Montserrat and Anton", () => {
    const fonts = [
      {
        family: "Montserrat ExtraBold",
        file: "Montserrat-ExtraBold.ttf",
        file_url: "/api/system/fonts/Montserrat-ExtraBold.ttf",
        ass_em_scale: 0.64,
      },
      {
        family: "Anton",
        file: "Anton-Regular.ttf",
        file_url: "/api/system/fonts/Anton-Regular.ttf",
        ass_em_scale: 0.577,
      },
    ];
    for (const family of ["Montserrat ExtraBold", "Anton"]) {
      const doc = makeDoc({
        hook_text: "Judul uji",
        style: {
          font_family: family,
          hook: { enabled: true, duration: 5, size: 96, color: "#FFFFFF" },
          subtitle: { enabled: true, size: 104, color: "#FFFFFF" },
        },
        overlays: [
          {
            id: "lbl-1",
            type: "label",
            text: "Teks baru",
            start: 0,
            end: 3,
            x: 0.5,
            y: 0.35,
            rotation: 0,
            style: {
              size: 52,
              color: "#FFFFFF",
              box: { enabled: true, color: "#000000", opacity: 0.75, padding: 16 },
            },
          },
        ],
      });
      const { container, unmount } = render(
        <EditorStage
          doc={doc}
          ctx={defaultCtx}
          playback={makePlayback({ outTime: 1 })}
          fonts={fonts}
          selection={null}
          onSelect={vi.fn()}
          safeArea={false}
          onToggleSafeArea={vi.fn()}
        />,
      );

      const hookEl = container.querySelector(".clip-hook-overlay") as HTMLElement;
      const subEl = container.querySelector(".clip-subtitle-overlay") as HTMLElement;
      const lblEl = container.querySelector(".clip-label-overlay") as HTMLElement;
      const reactStyle = (el: HTMLElement) =>
        (Object.entries(el).find(([k]) => k.startsWith("__reactProps$"))?.[1] as
          | { style?: Record<string, string> }
          | undefined)?.style;

      expect(reactStyle(hookEl)?.lineHeight).toBe(`${(96 / 1920) * 100}cqh`);
      expect(reactStyle(subEl)?.lineHeight).toBe(`${(104 / 1920) * 100}cqh`);
      expect(reactStyle(lblEl)?.lineHeight).toBe(`${(52 / 1920) * 100}cqh`);
      expect(lblEl.style.transform).toContain("translate(-50%, -50%)");
      expect(lblEl.querySelector("svg.editor-text-box-layer path")).not.toBeNull();
      unmount();
    }
  });

  it("Task 2: renders label rotation negated (-rotation deg) and middle anchor with offset_y", () => {
    const doc = makeDoc({
      overlays: [
        {
          id: "lbl-1",
          type: "label",
          start: 1,
          end: 5,
          x: 0.5,
          y: 0.35,
          rotation: 30,
          text: "Miring",
          style: { size: 48, color: "#FFFFFF" },
        },
      ],
      style: {
        font: { family: "Poppins" },
        hook: {
          enabled: true,
          duration: 5,
          size: 64,
          color: "#FFFFFF",
          position: { anchor: "middle", offset_y: 200 },
        },
        subtitle: {
          enabled: true,
          size: 56,
          color: "#FFFFFF",
          position: { anchor: "middle", offset_y: 200 },
        },
      },
    });
    const { container } = render(
      <EditorStage
        doc={doc}
        ctx={defaultCtx}
        playback={makePlayback({ outTime: 2.5 })}
        selection={null}
        onSelect={vi.fn()}
        safeArea={false}
        onToggleSafeArea={vi.fn()}
      />,
    );

    const lbl = container.querySelector(".clip-label-overlay") as HTMLElement;
    expect(lbl.style.transform).toContain("rotate(-30deg)");

    const hook = container.querySelector(".clip-hook-overlay") as HTMLElement;
    const sub = container.querySelector(".clip-subtitle-overlay") as HTMLElement;
    const hookTop = Number.parseFloat(hook.style.top.replace(/[^0-9.-]/g, ""));
    const subTop = Number.parseFloat(sub.style.top.replace(/[^0-9.-]/g, ""));
    expect(hookTop).toBeCloseTo(60.417, 2);
    expect(subTop).toBeCloseTo(60.417, 2);
  });

  it("Task 2: selects via hitStack, cycles stacked elements, clears on empty canvas, and renders handles", () => {
    const doc = makeDoc({
      overlays: [
        {
          id: "lbl-1",
          type: "label",
          start: 1,
          end: 5,
          x: 0.5,
          y: 0.5,
          rotation: 0,
          text: "Bawah",
          style: { size: 48, color: "#FFFFFF" },
        },
        {
          id: "lbl-2",
          type: "label",
          start: 1,
          end: 5,
          x: 0.5,
          y: 0.5,
          rotation: 0,
          text: "Atas",
          style: { size: 48, color: "#FFFFFF" },
        },
      ],
    });
    const onSelect = vi.fn();
    const { container, rerender } = render(
      <EditorStage
        doc={doc}
        ctx={defaultCtx}
        playback={makePlayback({ outTime: 2.5 })}
        selection={{ kind: "overlay", id: "lbl-2" }}
        onSelect={onSelect}
        safeArea={false}
        onToggleSafeArea={vi.fn()}
      />,
    );

    // Selected label has 4 corner resize handles and 1 rotate handle
    expect(container.querySelectorAll("[data-handle='resize']").length).toBe(4);
    expect(container.querySelectorAll("[data-handle='rotate']").length).toBe(1);

    const canvas = container.querySelector(".editor-stage-canvas") as HTMLElement;
    const mockRect = (el: Element | null, left: number, top: number, width: number, height: number) => {
      if (!el) return;
      Object.defineProperty(el, "getBoundingClientRect", {
        configurable: true,
        value: () => ({ left, top, right: left + width, bottom: top + height, width, height }),
      });
    };
    mockRect(canvas, 0, 0, 360, 640);
    const labels = container.querySelectorAll(".clip-label-overlay");
    mockRect(labels[0], 100, 280, 160, 60); // lbl-1
    mockRect(labels[1], 100, 280, 160, 60); // lbl-2 (on top)

    // First click at (180, 310) picks top overlay lbl-2
    fireEvent(canvas, new MouseEvent("pointerdown", { bubbles: true, clientX: 180, clientY: 310, button: 0 }));
    fireEvent(window, new MouseEvent("pointerup", { bubbles: true, clientX: 180, clientY: 310 }));
    expect(onSelect).toHaveBeenLastCalledWith({ kind: "overlay", id: "lbl-2" });

    // Repeated click within 4px cycles to lbl-1 underneath
    fireEvent(canvas, new MouseEvent("pointerdown", { bubbles: true, clientX: 181, clientY: 311, button: 0 }));
    fireEvent(window, new MouseEvent("pointerup", { bubbles: true, clientX: 181, clientY: 311 }));
    expect(onSelect).toHaveBeenLastCalledWith({ kind: "overlay", id: "lbl-1" });

    // Click empty area -> null
    fireEvent(canvas, new MouseEvent("pointerdown", { bubbles: true, clientX: 10, clientY: 10, button: 0 }));
    fireEvent(window, new MouseEvent("pointerup", { bubbles: true, clientX: 10, clientY: 10 }));
    expect(onSelect).toHaveBeenLastCalledWith(null);

    // Hook selected -> 4 resize handles, no rotate handle
    rerender(
      <EditorStage
        doc={doc}
        ctx={defaultCtx}
        playback={makePlayback({ outTime: 2.5 })}
        selection={{ kind: "hook" }}
        onSelect={onSelect}
        safeArea={false}
        onToggleSafeArea={vi.fn()}
      />,
    );
    expect(container.querySelectorAll("[data-handle='resize']").length).toBe(4);
    expect(container.querySelectorAll("[data-handle='rotate']").length).toBe(0);
  });

  it("Task 2: drags label/hook/logo, ignores <3px click, cancels on Esc/pointercancel, and respects locked", async () => {
    const preview = vi.fn();
    const commit = vi.fn();
    const cancel = vi.fn();
    const onSelect = vi.fn();
    const doc = makeDoc();
    const { container, rerender } = render(
      <EditorStage
        doc={doc}
        ctx={defaultCtx}
        playback={makePlayback({ outTime: 2.5 })}
        selection={{ kind: "overlay", id: "lbl-1" }}
        onSelect={onSelect}
        safeArea={false}
        onToggleSafeArea={vi.fn()}
        preview={preview}
        commit={commit}
        cancel={cancel}
        locked={false}
      />,
    );

    const canvas = container.querySelector(".editor-stage-canvas") as HTMLElement;
    const mockRect = (el: Element | null, left: number, top: number, width: number, height: number) => {
      if (!el) return;
      Object.defineProperty(el, "getBoundingClientRect", {
        configurable: true,
        value: () => ({ left, top, right: left + width, bottom: top + height, width, height }),
      });
    };
    mockRect(canvas, 0, 0, 360, 640);
    const lbl = container.querySelector(".clip-label-overlay") as HTMLElement;
    mockRect(lbl, 120, 200, 120, 48);
    const hook = container.querySelector(".clip-hook-overlay") as HTMLElement;
    mockRect(hook, 20, 40, 320, 60);
    const logo = container.querySelector(".editor-stage-logo") as HTMLElement;
    mockRect(logo, 280, 16, 54, 54);

    // 1. Click without moving (<3px) -> no preview, no commit
    fireEvent(canvas, new MouseEvent("pointerdown", { bubbles: true, clientX: 180, clientY: 224, button: 0 }));
    fireEvent(window, new MouseEvent("pointermove", { bubbles: true, clientX: 181, clientY: 225 }));
    fireEvent(window, new MouseEvent("pointerup", { bubbles: true, clientX: 181, clientY: 225 }));
    expect(preview).not.toHaveBeenCalled();
    expect(commit).not.toHaveBeenCalled();

    // 2. Drag label -> preview(updateOverlay) + commit on pointerup
    fireEvent(canvas, new MouseEvent("pointerdown", { bubbles: true, clientX: 180, clientY: 224, button: 0 }));
    fireEvent(window, new MouseEvent("pointermove", { bubbles: true, clientX: 216, clientY: 288 }));
    fireEvent(window, new MouseEvent("pointerup", { bubbles: true, clientX: 216, clientY: 288 }));
    expect(preview).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "updateOverlay",
        id: "lbl-1",
      }),
    );
    expect(commit).toHaveBeenCalledTimes(1);

    // 3. Drag + Esc -> cancel, no commit
    preview.mockClear();
    commit.mockClear();
    cancel.mockClear();
    fireEvent(canvas, new MouseEvent("pointerdown", { bubbles: true, clientX: 180, clientY: 224, button: 0 }));
    fireEvent(window, new MouseEvent("pointermove", { bubbles: true, clientX: 220, clientY: 260 }));
    fireEvent.keyDown(window, { key: "Escape" });
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(commit).not.toHaveBeenCalled();

    // 4. Drag + pointercancel -> cancel
    cancel.mockClear();
    fireEvent(canvas, new MouseEvent("pointerdown", { bubbles: true, clientX: 180, clientY: 224, button: 0 }));
    fireEvent(window, new MouseEvent("pointermove", { bubbles: true, clientX: 220, clientY: 260 }));
    fireEvent(window, new MouseEvent("pointercancel", { bubbles: true }));
    expect(cancel).toHaveBeenCalledTimes(1);

    // 5. Drag hook to middle third -> setStyle ["hook", "position"] with anchor "middle" and exact integer offset_y (no jump)
    preview.mockClear();
    commit.mockClear();
    fireEvent(canvas, new MouseEvent("pointerdown", { bubbles: true, clientX: 180, clientY: 70, button: 0 }));
    fireEvent(window, new MouseEvent("pointermove", { bubbles: true, clientX: 180, clientY: 320 }));
    fireEvent(window, new MouseEvent("pointerup", { bubbles: true, clientX: 180, clientY: 320 }));
    // startTop = 40/640*1920 = 120, height = 60/640*1920 = 180, dy = 250/640*1920 = 750
    // newTop = 870, center = 870 + 90 = 960 -> offset_y = 0
    expect(preview).toHaveBeenCalledWith({
      type: "setStyle",
      path: ["hook", "position"],
      value: { anchor: "middle", offset_y: 0 },
    });
    expect(commit).toHaveBeenCalledTimes(1);

    // 5b. Drag label near center (within 8px) -> guide lines appear and disappear on pointerup
    preview.mockClear();
    commit.mockClear();
    fireEvent(canvas, new MouseEvent("pointerdown", { bubbles: true, clientX: 180, clientY: 224, button: 0 }));
    // Move label center from (180, 224) to (184, 323) — within 8px of canvas center (180, 320)
    fireEvent(window, new MouseEvent("pointermove", { bubbles: true, clientX: 184, clientY: 323 }));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 25));
    });
    expect(container.querySelector('[data-guide="vcenter"]')).not.toBeNull();
    expect(container.querySelector('[data-guide="hcenter"]')).not.toBeNull();
    fireEvent(window, new MouseEvent("pointerup", { bubbles: true, clientX: 184, clientY: 323 }));
    expect(container.querySelector(".editor-stage-guide")).toBeNull();

    // 5c. Drag then return to start position before release -> cancel(), no commit
    preview.mockClear();
    commit.mockClear();
    cancel.mockClear();
    fireEvent(canvas, new MouseEvent("pointerdown", { bubbles: true, clientX: 180, clientY: 224, button: 0 }));
    fireEvent(window, new MouseEvent("pointermove", { bubbles: true, clientX: 240, clientY: 280 }));
    fireEvent(window, new MouseEvent("pointermove", { bubbles: true, clientX: 180, clientY: 224 }));
    fireEvent(window, new MouseEvent("pointerup", { bubbles: true, clientX: 180, clientY: 224 }));
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(commit).not.toHaveBeenCalled();

    // 5d. trimPending=true -> click selects, drag does not preview
    preview.mockClear();
    onSelect.mockClear();
    rerender(
      <EditorStage
        doc={doc}
        ctx={defaultCtx}
        playback={makePlayback({ outTime: 2.5 })}
        selection={{ kind: "overlay", id: "lbl-1" }}
        onSelect={onSelect}
        safeArea={false}
        onToggleSafeArea={vi.fn()}
        preview={preview}
        commit={commit}
        cancel={cancel}
        trimPending={true}
      />,
    );
    fireEvent(canvas, new MouseEvent("pointerdown", { bubbles: true, clientX: 180, clientY: 224, button: 0 }));
    fireEvent(window, new MouseEvent("pointermove", { bubbles: true, clientX: 250, clientY: 300 }));
    fireEvent(window, new MouseEvent("pointerup", { bubbles: true, clientX: 250, clientY: 300 }));
    expect(onSelect).toHaveBeenCalledWith({ kind: "overlay", id: "lbl-1" });
    expect(preview).not.toHaveBeenCalled();
    rerender(
      <EditorStage
        doc={doc}
        ctx={defaultCtx}
        playback={makePlayback({ outTime: 2.5 })}
        selection={{ kind: "overlay", id: "lbl-1" }}
        onSelect={onSelect}
        safeArea={false}
        onToggleSafeArea={vi.fn()}
        preview={preview}
        commit={commit}
        cancel={cancel}
      />,
    );

    // 6. Drag logo to top-left -> setLogo with anchor "top-left"
    preview.mockClear();
    commit.mockClear();
    fireEvent(canvas, new MouseEvent("pointerdown", { bubbles: true, clientX: 300, clientY: 40, button: 0 }));
    fireEvent(window, new MouseEvent("pointermove", { bubbles: true, clientX: 30, clientY: 40 }));
    fireEvent(window, new MouseEvent("pointerup", { bubbles: true, clientX: 30, clientY: 40 }));
    expect(preview).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "setLogo",
        logo: expect.objectContaining({ anchor: "top-left" }),
      }),
    );
    expect(commit).toHaveBeenCalledTimes(1);

    // 7. Locked -> click still selects, drag does not preview
    preview.mockClear();
    onSelect.mockClear();
    rerender(
      <EditorStage
        doc={doc}
        ctx={defaultCtx}
        playback={makePlayback({ outTime: 2.5 })}
        selection={{ kind: "overlay", id: "lbl-1" }}
        onSelect={onSelect}
        safeArea={false}
        onToggleSafeArea={vi.fn()}
        preview={preview}
        commit={commit}
        cancel={cancel}
        locked={true}
      />,
    );
    fireEvent(canvas, new MouseEvent("pointerdown", { bubbles: true, clientX: 180, clientY: 224, button: 0 }));
    fireEvent(window, new MouseEvent("pointermove", { bubbles: true, clientX: 250, clientY: 300 }));
    fireEvent(window, new MouseEvent("pointerup", { bubbles: true, clientX: 250, clientY: 300 }));
    expect(onSelect).toHaveBeenCalledWith({ kind: "overlay", id: "lbl-1" });
    expect(preview).not.toHaveBeenCalled();
  });

  it("Task 2: resizes with corner handle, rotates label, and nudges with arrow keys when focused", () => {
    vi.useFakeTimers();
    const preview = vi.fn();
    const commit = vi.fn();
    const doc = makeDoc();
    const { container } = render(
      <EditorStage
        doc={doc}
        ctx={defaultCtx}
        playback={makePlayback({ outTime: 2.5 })}
        selection={{ kind: "overlay", id: "lbl-1" }}
        onSelect={vi.fn()}
        safeArea={false}
        onToggleSafeArea={vi.fn()}
        preview={preview}
        commit={commit}
        cancel={vi.fn()}
      />,
    );

    const canvas = container.querySelector(".editor-stage-canvas") as HTMLElement;
    const lbl = container.querySelector(".clip-label-overlay") as HTMLElement;
    Object.defineProperty(canvas, "getBoundingClientRect", {
      configurable: true,
      value: () => ({ left: 0, top: 0, right: 360, bottom: 640, width: 360, height: 640 }),
    });
    Object.defineProperty(lbl, "getBoundingClientRect", {
      configurable: true,
      value: () => ({ left: 130, top: 200, right: 230, bottom: 248, width: 100, height: 48 }),
    });

    // Resize handle at 2x start distance -> size = 2 * 48 = 96
    const seHandle = container.querySelector("[data-handle='resize'][data-corner='se']") as HTMLElement;
    // Center is (180, 224), SE corner is (230, 248) -> dx=50, dy=24 -> 2x is (280, 272)
    fireEvent(seHandle, new MouseEvent("pointerdown", { bubbles: true, clientX: 230, clientY: 248, button: 0 }));
    fireEvent(window, new MouseEvent("pointermove", { bubbles: true, clientX: 280, clientY: 272 }));
    fireEvent(window, new MouseEvent("pointerup", { bubbles: true, clientX: 280, clientY: 272 }));
    expect(preview).toHaveBeenCalledWith({
      type: "updateOverlay",
      id: "lbl-1",
      patch: { style: { size: 96, color: "#FFFFFF" } },
    });
    expect(commit).toHaveBeenCalledTimes(1);

    // Rotate handle 30 deg CCW -> rotation = 30; Shift -> multiple of 15
    preview.mockClear();
    commit.mockClear();
    const rotHandle = container.querySelector("[data-handle='rotate']") as HTMLElement;
    // Center is (180, 224), start (180, 180) -> dist 44 up. 30 deg CCW on screen: (180 - 44*sin(30), 224 - 44*cos(30)) = (158, 185.895)
    fireEvent(rotHandle, new MouseEvent("pointerdown", { bubbles: true, clientX: 180, clientY: 180, button: 0 }));
    fireEvent(window, new MouseEvent("pointermove", { bubbles: true, clientX: 158, clientY: 185.895 }));
    fireEvent(window, new MouseEvent("pointerup", { bubbles: true, clientX: 158, clientY: 185.895 }));
    const rotCall = preview.mock.calls.find((c) => c[0]?.patch?.rotation !== undefined)?.[0];
    expect(rotCall.patch.rotation).toBeCloseTo(30, 1);
    expect(commit).toHaveBeenCalledTimes(1);

    // Shift+rotate ~22 deg CCW -> snaps to 15
    preview.mockClear();
    const px22 = 180 - 44 * Math.sin((22 * Math.PI) / 180);
    const py22 = 224 - 44 * Math.cos((22 * Math.PI) / 180);
    fireEvent(rotHandle, new MouseEvent("pointerdown", { bubbles: true, clientX: 180, clientY: 180, button: 0 }));
    fireEvent(window, new MouseEvent("pointermove", { bubbles: true, clientX: px22, clientY: py22, shiftKey: true }));
    fireEvent(window, new MouseEvent("pointerup", { bubbles: true, clientX: px22, clientY: py22, shiftKey: true }));
    const snapRotCall = preview.mock.calls.find((c) => c[0]?.patch?.rotation !== undefined)?.[0];
    expect(snapRotCall.patch.rotation).toBe(15);

    // Arrow key nudge when focused on label -> 1% (0.01) and Shift+arrow -> 5% (0.05), debounced 400ms
    preview.mockClear();
    commit.mockClear();
    lbl.focus();
    fireEvent.keyDown(lbl, { key: "ArrowRight" });
    fireEvent.keyDown(lbl, { key: "ArrowDown", shiftKey: true });
    expect(preview).toHaveBeenCalledTimes(2);
    expect(commit).not.toHaveBeenCalled();
    vi.advanceTimersByTime(400);
    expect(commit).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });

  it("Task 3: double-click opens inline textarea, Enter/blur dispatches, Shift+Enter adds newline, Esc cancels without clearing selection", () => {
    const dispatch = vi.fn();
    const onSelect = vi.fn();
    const doc = makeDoc();
    const { container, rerender } = render(
      <EditorStage
        doc={doc}
        ctx={defaultCtx}
        playback={makePlayback({ outTime: 2.5 })}
        selection={{ kind: "overlay", id: "lbl-1" }}
        onSelect={onSelect}
        safeArea={false}
        onToggleSafeArea={vi.fn()}
        dispatch={dispatch}
      />,
    );

    // 1. Double-click label -> textarea with text, Enter dispatches updateOverlay
    const lbl = container.querySelector(".clip-label-overlay") as HTMLElement;
    fireEvent.doubleClick(lbl);
    let ta = container.querySelector("textarea.editor-stage-inline-input") as HTMLTextAreaElement | null;
    expect(ta).not.toBeNull();
    expect(ta?.value).toBe("Label aktif");
    // The box is a positioned sibling, so an unpositioned textarea would be painted underneath it.
    expect(lbl.querySelector("svg.editor-text-box-layer")).not.toBeNull();
    expect(ta).toHaveStyle({ position: "relative", zIndex: "1" });
    fireEvent.change(ta!, { target: { value: "Label baru" } });
    fireEvent.keyDown(ta!, { key: "Enter" });
    expect(dispatch).toHaveBeenCalledWith({
      type: "updateOverlay",
      id: "lbl-1",
      patch: { text: "Label baru" },
    });
    expect(container.querySelector("textarea.editor-stage-inline-input")).toBeNull();

    // 2. Shift+Enter does NOT commit (allows newline), Esc cancels without dispatch or clearing selection
    dispatch.mockClear();
    onSelect.mockClear();
    fireEvent.doubleClick(container.querySelector(".clip-label-overlay") as HTMLElement);
    ta = container.querySelector("textarea.editor-stage-inline-input") as HTMLTextAreaElement;
    fireEvent.keyDown(ta, { key: "Enter", shiftKey: true });
    expect(dispatch).not.toHaveBeenCalled();
    expect(container.querySelector("textarea.editor-stage-inline-input")).not.toBeNull();
    fireEvent.change(ta, { target: { value: "Batal" } });
    fireEvent.keyDown(ta, { key: "Escape" });
    expect(dispatch).not.toHaveBeenCalled();
    expect(onSelect).not.toHaveBeenCalledWith(null);
    expect(container.querySelector("textarea.editor-stage-inline-input")).toBeNull();

    // 3. Empty label text -> reverts without dispatch
    fireEvent.doubleClick(container.querySelector(".clip-label-overlay") as HTMLElement);
    ta = container.querySelector("textarea.editor-stage-inline-input") as HTMLTextAreaElement;
    fireEvent.change(ta, { target: { value: "   " } });
    fireEvent.blur(ta);
    expect(dispatch).not.toHaveBeenCalled();

    // 4. Double-click hook -> blur dispatches setHookText
    fireEvent.doubleClick(container.querySelector(".clip-hook-overlay") as HTMLElement);
    ta = container.querySelector("textarea.editor-stage-inline-input") as HTMLTextAreaElement;
    expect(ta.value).toBe("Judul hook aktif");
    fireEvent.change(ta, { target: { value: "Hook baru" } });
    fireEvent.blur(ta);
    expect(dispatch).toHaveBeenCalledWith({ type: "setHookText", text: "Hook baru" });

    // 5. Double-click subtitle -> empty rejected with message; non-empty dispatches updateLine
    dispatch.mockClear();
    fireEvent.doubleClick(container.querySelector(".clip-subtitle-overlay") as HTMLElement);
    ta = container.querySelector("textarea.editor-stage-inline-input") as HTMLTextAreaElement;
    fireEvent.change(ta, { target: { value: "" } });
    fireEvent.keyDown(ta, { key: "Enter" });
    expect(dispatch).not.toHaveBeenCalled();
    expect(
      screen.getByText("Teks baris tidak boleh kosong. Pakai Hapus baris bila ingin membuangnya."),
    ).toBeInTheDocument();

    fireEvent.change(ta, { target: { value: "Baris baru" } });
    fireEvent.keyDown(ta, { key: "Enter" });
    expect(dispatch).toHaveBeenCalledWith({
      type: "updateLine",
      id: 1,
      text: "Baris baru",
    });

    // 6. Locked -> doubleClick does not open textarea
    rerender(
      <EditorStage
        doc={doc}
        ctx={defaultCtx}
        playback={makePlayback({ outTime: 2.5 })}
        selection={{ kind: "overlay", id: "lbl-1" }}
        onSelect={onSelect}
        safeArea={false}
        onToggleSafeArea={vi.fn()}
        dispatch={dispatch}
        locked={true}
      />,
    );
    fireEvent.doubleClick(container.querySelector(".clip-label-overlay") as HTMLElement);
    expect(container.querySelector("textarea.editor-stage-inline-input")).toBeNull();
  });

  it("Task 4: pans/zooms face_crop and fit_blur when active part selected, blocks facecam & inactive part, and handles preset drop", () => {
    vi.useFakeTimers();
    const preview = vi.fn();
    const commit = vi.fn();
    const dispatch = vi.fn();
    const onSelect = vi.fn();

    // 1. face_crop active at outTime=2.5 (index 0)
    const cropDoc = makeDoc({
      overlays: [],
      hook_text: "",
      subtitles: [],
      style: { font: { family: "Poppins" }, hook: { enabled: false }, subtitle: { enabled: false }, logo: null },
      layout_segments: [
        { start: 0, end: 5, layout: "face_crop", params: { x: 0.5, zoom: 1 }, piece_index: 0, user_override: true },
        { start: 5, end: 15, layout: "fit_blur", params: { y: 0, scale: 1 }, piece_index: 0, user_override: true },
      ],
    });
    const { container, rerender } = render(
      <EditorStage
        doc={cropDoc}
        ctx={defaultCtx}
        playback={makePlayback({ outTime: 2.5, sourceSize: { width: 1920, height: 1080 } })}
        selection={{ kind: "part", index: 0 }}
        onSelect={onSelect}
        safeArea={false}
        onToggleSafeArea={vi.fn()}
        dispatch={dispatch}
        preview={preview}
        commit={commit}
        cancel={vi.fn()}
      />,
    );
    const canvas = container.querySelector(".editor-stage-canvas") as HTMLElement;
    Object.defineProperty(canvas, "getBoundingClientRect", {
      configurable: true,
      value: () => ({ left: 0, top: 0, right: 360, bottom: 640, width: 360, height: 640 }),
    });

    // Drag horizontally right -> setPartParam x smaller than start (0.5)
    fireEvent(canvas, new MouseEvent("pointerdown", { bubbles: true, clientX: 180, clientY: 320, button: 0 }));
    fireEvent(window, new MouseEvent("pointermove", { bubbles: true, clientX: 270, clientY: 320 }));
    fireEvent(window, new MouseEvent("pointerup", { bubbles: true, clientX: 270, clientY: 320 }));
    expect(preview).toHaveBeenCalledWith(
      expect.objectContaining({ type: "setPartParam", index: 0, key: "x" }),
    );
    const panCall = preview.mock.calls.find((c) => c[0]?.key === "x")?.[0];
    expect(panCall.value).toBeLessThan(0.5);
    expect(commit).toHaveBeenCalledTimes(1);

    // Ctrl+wheel -> setPartParam zoom, one commit after 400ms
    preview.mockClear();
    commit.mockClear();
    const w1 = new WheelEvent("wheel", { deltaY: -100, ctrlKey: true, bubbles: true, cancelable: true });
    const w2 = new WheelEvent("wheel", { deltaY: -100, ctrlKey: true, bubbles: true, cancelable: true });
    canvas.dispatchEvent(w1);
    canvas.dispatchEvent(w2);
    expect(w1.defaultPrevented).toBe(true);
    expect(preview).toHaveBeenLastCalledWith({ type: "setPartParam", index: 0, key: "zoom", value: 1.1 });
    expect(commit).not.toHaveBeenCalled();
    vi.advanceTimersByTime(400);
    expect(commit).toHaveBeenCalledTimes(1);

    // 2. Selected part index 1 while playhead at index 0 -> click selects index 0, does not drag
    preview.mockClear();
    onSelect.mockClear();
    rerender(
      <EditorStage
        doc={cropDoc}
        ctx={defaultCtx}
        playback={makePlayback({ outTime: 2.5, sourceSize: { width: 1920, height: 1080 } })}
        selection={{ kind: "part", index: 1 }}
        onSelect={onSelect}
        safeArea={false}
        onToggleSafeArea={vi.fn()}
        dispatch={dispatch}
        preview={preview}
        commit={commit}
        cancel={vi.fn()}
      />,
    );
    fireEvent(canvas, new MouseEvent("pointerdown", { bubbles: true, clientX: 180, clientY: 320, button: 0 }));
    fireEvent(window, new MouseEvent("pointermove", { bubbles: true, clientX: 100, clientY: 320 }));
    fireEvent(window, new MouseEvent("pointerup", { bubbles: true, clientX: 100, clientY: 320 }));
    expect(onSelect).toHaveBeenCalledWith({ kind: "part", index: 0 });
    expect(preview).not.toHaveBeenCalled();

    // 3. fit_blur at outTime=7 (index 1) -> drag changes y, Ctrl+wheel changes scale
    preview.mockClear();
    commit.mockClear();
    rerender(
      <EditorStage
        doc={cropDoc}
        ctx={defaultCtx}
        playback={makePlayback({ outTime: 7, sourceSize: { width: 1920, height: 1080 } })}
        selection={{ kind: "part", index: 1 }}
        onSelect={onSelect}
        safeArea={false}
        onToggleSafeArea={vi.fn()}
        dispatch={dispatch}
        preview={preview}
        commit={commit}
        cancel={vi.fn()}
      />,
    );
    fireEvent(canvas, new MouseEvent("pointerdown", { bubbles: true, clientX: 180, clientY: 320, button: 0 }));
    fireEvent(window, new MouseEvent("pointermove", { bubbles: true, clientX: 180, clientY: 400 }));
    fireEvent(window, new MouseEvent("pointerup", { bubbles: true, clientX: 180, clientY: 400 }));
    expect(preview).toHaveBeenCalledWith(
      expect.objectContaining({ type: "setPartParam", index: 1, key: "y" }),
    );
    expect(commit).toHaveBeenCalledTimes(1);

    // 4. facecam layout -> cannot drag, shows note "Atur bingkai ini di panel Properti"
    preview.mockClear();
    const facecamDoc = makeDoc({
      overlays: [],
      hook_text: "",
      subtitles: [],
      style: { font: { family: "Poppins" }, hook: { enabled: false }, subtitle: { enabled: false }, logo: null },
      layout_segments: [
        { start: 0, end: 15, layout: "facecam_gameplay", params: { split: 0.34, game_x: 0.5 }, piece_index: 0, user_override: true },
      ],
    });
    rerender(
      <EditorStage
        doc={facecamDoc}
        ctx={defaultCtx}
        playback={makePlayback({ outTime: 2.5 })}
        selection={{ kind: "part", index: 0 }}
        onSelect={onSelect}
        safeArea={false}
        onToggleSafeArea={vi.fn()}
        dispatch={dispatch}
        preview={preview}
        commit={commit}
        cancel={vi.fn()}
      />,
    );
    expect(screen.getByText("Atur bingkai ini di panel Properti")).toBeInTheDocument();
    fireEvent(canvas, new MouseEvent("pointerdown", { bubbles: true, clientX: 180, clientY: 320, button: 0 }));
    fireEvent(window, new MouseEvent("pointermove", { bubbles: true, clientX: 100, clientY: 320 }));
    fireEvent(window, new MouseEvent("pointerup", { bubbles: true, clientX: 100, clientY: 320 }));
    expect(preview).not.toHaveBeenCalled();

    // 5. Preset drop on canvas -> addLabel at drop point + select new label; locked -> ignored
    dispatch.mockClear();
    onSelect.mockClear();
    const dropEv = new MouseEvent("drop", { bubbles: true, cancelable: true, clientX: 180, clientY: 160 });
    Object.defineProperty(dropEv, "dataTransfer", {
      value: {
        types: ["application/x-kliplah-preset"],
        getData: (t: string) => (t === "application/x-kliplah-preset" ? "judul-besar" : ""),
      },
    });
    fireEvent(canvas, dropEv);
    expect(dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "addLabel",
        t: 2.5,
        x: 0.5,
        y: 0.25,
        preset: expect.objectContaining({ id: "judul-besar" }),
        id: expect.any(String),
      }),
    );
    expect(onSelect).toHaveBeenCalledWith({ kind: "overlay", id: expect.any(String) });

    dispatch.mockClear();
    rerender(
      <EditorStage
        doc={cropDoc}
        ctx={defaultCtx}
        playback={makePlayback({ outTime: 2.5 })}
        selection={null}
        onSelect={onSelect}
        safeArea={false}
        onToggleSafeArea={vi.fn()}
        dispatch={dispatch}
        locked={true}
      />,
    );
    fireEvent.drop(canvas, {
      clientX: 180,
      clientY: 160,
      dataTransfer: {
        types: ["application/x-kliplah-preset"],
        getData: () => "judul-besar",
      },
    });
    expect(dispatch).not.toHaveBeenCalled();
    vi.useRealTimers();
  });

  it("Minor 1-4: e.detail>=2 ignores stack cycle & edits selected; editingRef blocks double blur dispatch; pointerdown flushes wheel timer; unmount cancels drag", () => {
    vi.useFakeTimers();
    const dispatch = vi.fn();
    const preview = vi.fn();
    const commit = vi.fn();
    const cancel = vi.fn();
    const onSelect = vi.fn();

    // Minor 1: label stacked over hook -> click (label), click (hook), dblclick (detail>=2) -> stays hook & edits hook
    const stackedDoc = makeDoc();
    const { container, rerender, unmount } = render(
      <EditorStage
        doc={stackedDoc}
        ctx={defaultCtx}
        playback={makePlayback({ outTime: 2.5 })}
        selection={null}
        onSelect={onSelect}
        safeArea={false}
        onToggleSafeArea={vi.fn()}
        dispatch={dispatch}
        preview={preview}
        commit={commit}
        cancel={cancel}
      />,
    );
    const canvas = container.querySelector(".editor-stage-canvas") as HTMLElement;
    const lbl = container.querySelector(".clip-label-overlay") as HTMLElement;
    const hook = container.querySelector(".clip-hook-overlay") as HTMLElement;
    const mockRect = (el: Element | null, left: number, top: number, width: number, height: number) => {
      if (!el) return;
      Object.defineProperty(el, "getBoundingClientRect", {
        configurable: true,
        value: () => ({ left, top, right: left + width, bottom: top + height, width, height }),
      });
    };
    mockRect(canvas, 0, 0, 360, 640);
    mockRect(lbl, 100, 100, 160, 60);
    mockRect(hook, 20, 80, 320, 100);

    fireEvent(canvas, new MouseEvent("pointerdown", { bubbles: true, clientX: 180, clientY: 130, button: 0, detail: 1 }));
    fireEvent(window, new MouseEvent("pointerup", { bubbles: true, clientX: 180, clientY: 130 }));
    expect(onSelect).toHaveBeenLastCalledWith({ kind: "overlay", id: "lbl-1" });

    fireEvent(canvas, new MouseEvent("pointerdown", { bubbles: true, clientX: 180, clientY: 130, button: 0, detail: 1 }));
    fireEvent(window, new MouseEvent("pointerup", { bubbles: true, clientX: 180, clientY: 130 }));
    expect(onSelect).toHaveBeenLastCalledWith({ kind: "hook" });

    rerender(
      <EditorStage
        doc={stackedDoc}
        ctx={defaultCtx}
        playback={makePlayback({ outTime: 2.5 })}
        selection={{ kind: "hook" }}
        onSelect={onSelect}
        safeArea={false}
        onToggleSafeArea={vi.fn()}
        dispatch={dispatch}
        preview={preview}
        commit={commit}
        cancel={cancel}
      />,
    );
    fireEvent(canvas, new MouseEvent("pointerdown", { bubbles: true, clientX: 180, clientY: 130, button: 0, detail: 2 }));
    fireEvent(window, new MouseEvent("pointerup", { bubbles: true, clientX: 180, clientY: 130 }));
    expect(onSelect).toHaveBeenLastCalledWith({ kind: "hook" });
    fireEvent.doubleClick(lbl);
    let ta = container.querySelector("textarea.editor-stage-inline-input") as HTMLTextAreaElement;
    expect(ta.value).toBe("Judul hook aktif");

    // Minor 2: Enter then blur -> 1 dispatch; Esc then blur -> 0 dispatch
    fireEvent.change(ta, { target: { value: "Hook diedit" } });
    fireEvent.keyDown(ta, { key: "Enter" });
    fireEvent.blur(ta);
    expect(dispatch).toHaveBeenCalledTimes(1);

    dispatch.mockClear();
    fireEvent.doubleClick(lbl);
    ta = container.querySelector("textarea.editor-stage-inline-input") as HTMLTextAreaElement;
    fireEvent.change(ta, { target: { value: "Batal" } });
    fireEvent.keyDown(ta, { key: "Escape" });
    fireEvent.blur(ta);
    expect(dispatch).not.toHaveBeenCalled();

    // Minor 3: pointerdown flushes pending 400ms wheel timer before starting drag
    const cropDoc = makeDoc({
      overlays: [],
      hook_text: "",
      subtitles: [],
      style: { font: { family: "Poppins" }, hook: { enabled: false }, subtitle: { enabled: false }, logo: null },
      layout_segments: [
        { start: 0, end: 15, layout: "face_crop", params: { x: 0.5, zoom: 1 }, piece_index: 0, user_override: true },
      ],
    });
    rerender(
      <EditorStage
        doc={cropDoc}
        ctx={defaultCtx}
        playback={makePlayback({ outTime: 2.5, sourceSize: { width: 1920, height: 1080 } })}
        selection={{ kind: "part", index: 0 }}
        onSelect={onSelect}
        safeArea={false}
        onToggleSafeArea={vi.fn()}
        dispatch={dispatch}
        preview={preview}
        commit={commit}
        cancel={cancel}
      />,
    );
    commit.mockClear();
    canvas.dispatchEvent(new WheelEvent("wheel", { deltaY: -100, ctrlKey: true, bubbles: true, cancelable: true }));
    expect(commit).not.toHaveBeenCalled();
    fireEvent(canvas, new MouseEvent("pointerdown", { bubbles: true, clientX: 180, clientY: 320, button: 0 }));
    expect(commit).toHaveBeenCalledTimes(1);

    // Minor 4: unmount mid-drag cancels rAF and calls cancel()
    cancel.mockClear();
    fireEvent(window, new MouseEvent("pointermove", { bubbles: true, clientX: 220, clientY: 320 }));
    unmount();
    expect(cancel).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });

  it("Minor 5 & 7: arrow keys ignore unfocused/unselected element and clamped boundary arrow/wheel calls neither preview nor commit", () => {
    vi.useFakeTimers();
    const preview = vi.fn();
    const commit = vi.fn();
    const boundaryDoc = makeDoc({
      overlays: [
        {
          id: "lbl-1",
          type: "label",
          start: 1,
          end: 5,
          x: 0,
          y: 0.5,
          rotation: 0,
          text: "Tepi",
          style: { size: 56, color: "#FFFFFF" },
        },
      ],
      layout_segments: [
        { start: 0, end: 15, layout: "face_crop", params: { x: 0.5, zoom: 1 }, piece_index: 0, user_override: true },
      ],
    });

    // Minor 5: label focused (e.g. via Tab) while selection is null -> arrow key does NOT nudge and does NOT stopPropagation
    const { container, rerender } = render(
      <EditorStage
        doc={boundaryDoc}
        ctx={defaultCtx}
        playback={makePlayback({ outTime: 2.5 })}
        selection={null}
        onSelect={vi.fn()}
        safeArea={false}
        onToggleSafeArea={vi.fn()}
        preview={preview}
        commit={commit}
      />,
    );
    const lbl = container.querySelector('[data-stage-key="overlay:lbl-1"]') as HTMLElement;
    lbl.focus();
    const ev = new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true });
    lbl.dispatchEvent(ev);
    expect(preview).not.toHaveBeenCalled();
    expect(ev.defaultPrevented).toBe(false);

    // Minor 7: label selected & focused at x=0, ArrowLeft (clamped, no change) -> no preview, no commit
    rerender(
      <EditorStage
        doc={boundaryDoc}
        ctx={defaultCtx}
        playback={makePlayback({ outTime: 2.5 })}
        selection={{ kind: "overlay", id: "lbl-1" }}
        onSelect={vi.fn()}
        safeArea={false}
        onToggleSafeArea={vi.fn()}
        preview={preview}
        commit={commit}
      />,
    );
    lbl.focus();
    fireEvent.keyDown(lbl, { key: "ArrowLeft" });
    expect(preview).not.toHaveBeenCalled();
    vi.advanceTimersByTime(500);
    expect(commit).not.toHaveBeenCalled();

    // Minor 7: face_crop at zoom=1 (min), Ctrl+wheel down (zoom out, clamped) -> no preview, no commit
    rerender(
      <EditorStage
        doc={boundaryDoc}
        ctx={defaultCtx}
        playback={makePlayback({ outTime: 2.5 })}
        selection={{ kind: "part", index: 0 }}
        onSelect={vi.fn()}
        safeArea={false}
        onToggleSafeArea={vi.fn()}
        preview={preview}
        commit={commit}
      />,
    );
    const canvas = container.querySelector(".editor-stage-canvas") as HTMLElement;
    canvas.dispatchEvent(new WheelEvent("wheel", { deltaY: 100, ctrlKey: true, bubbles: true, cancelable: true }));
    expect(preview).not.toHaveBeenCalled();
    vi.advanceTimersByTime(500);
    expect(commit).not.toHaveBeenCalled();
    vi.useRealTimers();
  });

  it("V20b: stage tracks aspect without remounting video, applies 5% safe area, and handles framing drag rooms", () => {
    const preview = vi.fn();
    const commit = vi.fn();
    const HD = { width: 1920, height: 1080 };
    const cropDoc = makeDoc({
      aspect: "16:9",
      overlays: [],
      hook_text: "",
      subtitles: [],
      style: { font: { family: "Poppins" }, hook: { enabled: false }, subtitle: { enabled: false }, logo: null },
      layout_segments: [
        { start: 0, end: 15, layout: "face_crop", params: { x: 0.5, zoom: 1 }, piece_index: 0, user_override: true },
      ],
    });
    const { container, rerender } = render(
      <CanvasProvider value={canvasFor("16:9")}>
        <EditorStage
          doc={cropDoc}
          ctx={defaultCtx}
          playback={makePlayback({ outTime: 2.5, sourceSize: HD })}
          selection={{ kind: "part", index: 0 }}
          onSelect={vi.fn()}
          safeArea={true}
          onToggleSafeArea={vi.fn()}
          preview={preview}
          commit={commit}
          cancel={vi.fn()}
        />
      </CanvasProvider>,
    );
    const canvasEl = container.querySelector(".editor-stage-canvas") as HTMLElement;
    const videoBefore = container.querySelector("video");
    expect(canvasEl.style.aspectRatio).toBe("1920 / 1080");
    expect(parseFloat(canvasEl.style.getPropertyValue("--canvas-ratio"))).toBeCloseTo(1.7778, 3);
    const safeAreaEl = container.querySelector(".editor-safe-area") as HTMLElement;
    expect(safeAreaEl.style.top).toBe("5%");
    expect(safeAreaEl.style.bottom).toBe("5%");
    expect(safeAreaEl.style.left).toBe("5%");
    expect(safeAreaEl.style.right).toBe("5%");

    // Switching aspect does not remount <video>
    rerender(
      <CanvasProvider value={canvasFor("21:9")}>
        <EditorStage
          doc={{ ...cropDoc, aspect: "21:9" }}
          ctx={defaultCtx}
          playback={makePlayback({ outTime: 2.5, sourceSize: HD })}
          selection={{ kind: "part", index: 0 }}
          onSelect={vi.fn()}
          safeArea={true}
          onToggleSafeArea={vi.fn()}
          preview={preview}
          commit={commit}
          cancel={vi.fn()}
        />
      </CanvasProvider>,
    );
    expect(container.querySelector("video")).toBe(videoBefore);
    expect(canvasEl.style.aspectRatio).toBe("2520 / 1080");

    // Diagonal drag on 21:9 zoom 1 sends only focus_y (no x room)
    Object.defineProperty(canvasEl, "getBoundingClientRect", {
      configurable: true,
      value: () => ({ left: 0, top: 0, right: 630, bottom: 270, width: 630, height: 270 }),
    });
    fireEvent(canvasEl, new MouseEvent("pointerdown", { bubbles: true, clientX: 300, clientY: 135, button: 0 }));
    fireEvent(window, new MouseEvent("pointermove", { bubbles: true, clientX: 400, clientY: 185 }));
    fireEvent(window, new MouseEvent("pointerup", { bubbles: true, clientX: 400, clientY: 185 }));
    expect(preview.mock.calls.some((c) => c[0]?.key === "x")).toBe(false);
    expect(preview).toHaveBeenCalledWith(expect.objectContaining({ type: "setPartParam", key: "focus_y" }));

    // Zoom 2 diagonal drag sends both x and focus_y inside one commit
    preview.mockClear();
    commit.mockClear();
    const zoom2Doc = {
      ...cropDoc,
      aspect: "16:9",
      layout_segments: [
        { start: 0, end: 15, layout: "face_crop" as const, params: { x: 0.5, zoom: 2 }, piece_index: 0, user_override: true },
      ],
    };
    rerender(
      <CanvasProvider value={canvasFor("16:9")}>
        <EditorStage
          doc={zoom2Doc}
          ctx={defaultCtx}
          playback={makePlayback({ outTime: 2.5, sourceSize: HD })}
          selection={{ kind: "part", index: 0 }}
          onSelect={vi.fn()}
          safeArea={false}
          onToggleSafeArea={vi.fn()}
          preview={preview}
          commit={commit}
          cancel={vi.fn()}
        />
      </CanvasProvider>,
    );
    const rafQueue: FrameRequestCallback[] = [];
    const rafSpy = vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
      rafQueue.push(cb);
      return rafQueue.length;
    });
    const flushRaf = () => {
      while (rafQueue.length > 0) rafQueue.shift()?.(performance.now());
    };
    fireEvent(canvasEl, new MouseEvent("pointerdown", { bubbles: true, clientX: 300, clientY: 135, button: 0 }));
    fireEvent(window, new MouseEvent("pointermove", { bubbles: true, clientX: 360, clientY: 165 }));
    flushRaf();
    // Move back to dx=0 while dy remains offset -> x must reset to start (0.5)
    fireEvent(window, new MouseEvent("pointermove", { bubbles: true, clientX: 300, clientY: 165 }));
    flushRaf();
    fireEvent(window, new MouseEvent("pointerup", { bubbles: true, clientX: 300, clientY: 165 }));
    rafSpy.mockRestore();
    expect(preview).toHaveBeenCalledWith(expect.objectContaining({ type: "setPartParam", key: "x" }));
    expect(preview).toHaveBeenCalledWith(expect.objectContaining({ type: "setPartParam", key: "focus_y" }));
    expect(preview.mock.calls.filter((c) => c[0]?.key === "x").at(-1)?.[0]).toMatchObject({ value: 0.5 });
    expect(commit).toHaveBeenCalledTimes(1);

    // fit_solid 16:9 with 16:9 source has no y room -> drag sends nothing
    preview.mockClear();
    const fitDoc = {
      ...cropDoc,
      aspect: "16:9",
      layout_segments: [
        { start: 0, end: 15, layout: "fit_solid" as const, params: { y: -0.15, scale: 1 }, piece_index: 0, user_override: true },
      ],
    };
    rerender(
      <CanvasProvider value={canvasFor("16:9")}>
        <EditorStage
          doc={fitDoc}
          ctx={defaultCtx}
          playback={makePlayback({ outTime: 2.5, sourceSize: HD })}
          selection={{ kind: "part", index: 0 }}
          onSelect={vi.fn()}
          safeArea={false}
          onToggleSafeArea={vi.fn()}
          preview={preview}
          commit={commit}
          cancel={vi.fn()}
        />
      </CanvasProvider>,
    );
    fireEvent(canvasEl, new MouseEvent("pointerdown", { bubbles: true, clientX: 300, clientY: 135, button: 0 }));
    fireEvent(window, new MouseEvent("pointermove", { bubbles: true, clientX: 300, clientY: 200 }));
    fireEvent(window, new MouseEvent("pointerup", { bubbles: true, clientX: 300, clientY: 200 }));
    expect(preview).not.toHaveBeenCalled();
  });

  it("V20b: press without movement keeps offset_y unchanged in 16:9 and arrow keys still nudge it", () => {
    vi.useFakeTimers();
    const preview = vi.fn();
    const commit = vi.fn();
    const subDoc = makeDoc({
      aspect: "16:9",
      hook_text: "",
      overlays: [],
      style: {
        font: { family: "Poppins" },
        hook: { enabled: false },
        subtitle: { enabled: true, size: 56, color: "#FFFFFF", position: { anchor: "bottom", offset_y: 333 } },
        logo: null,
      },
    });
    const { container } = render(
      <CanvasProvider value={canvasFor("16:9")}>
        <EditorStage
          doc={subDoc}
          ctx={defaultCtx}
          playback={makePlayback({ outTime: 2.5, sourceSize: { width: 1920, height: 1080 } })}
          selection={{ kind: "line", id: 1 }}
          onSelect={vi.fn()}
          safeArea={false}
          onToggleSafeArea={vi.fn()}
          preview={preview}
          commit={commit}
          cancel={vi.fn()}
        />
      </CanvasProvider>,
    );
    const canvasEl = container.querySelector(".editor-stage-canvas") as HTMLElement;
    const subEl = container.querySelector('[data-stage-key="subtitle:1"]') as HTMLElement;
    Object.defineProperty(canvasEl, "getBoundingClientRect", {
      configurable: true,
      value: () => ({ left: 0, top: 0, right: 960, bottom: 540, width: 960, height: 540 }),
    });
    Object.defineProperty(subEl, "getBoundingClientRect", {
      configurable: true,
      value: () => ({ left: 100, top: 380, right: 860, bottom: 430, width: 760, height: 50 }),
    });
    fireEvent(canvasEl, new MouseEvent("pointerdown", { bubbles: true, clientX: 400, clientY: 400, button: 0 }));
    fireEvent(window, new MouseEvent("pointerup", { bubbles: true, clientX: 400, clientY: 400 }));
    expect(preview).not.toHaveBeenCalled();
    expect(commit).not.toHaveBeenCalled();

    subEl.focus();
    fireEvent.keyDown(subEl, { key: "ArrowUp" });
    expect(preview).toHaveBeenCalledWith(
      expect.objectContaining({ type: "setStyle", path: ["subtitle", "position"] }),
    );
    vi.useRealTimers();
  });

  it("Task 5: pointerdown while preview visible still selects element underneath and hides selection handles during preview", async () => {
    vi.useFakeTimers();
    const playSpy = vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(() => Promise.resolve());
    const fetchMock = vi.fn().mockImplementation((url: string) =>
      Promise.resolve(
        new Response(
          JSON.stringify(
            url.includes("/api/system/fonts")
              ? { fonts: [] }
              : {
                  state: "ready",
                  key: "0123456789abcdef",
                  window_start: 0,
                  window_end: 8,
                  url: "/api/clips/clip-1/preview/0123456789abcdef/video",
                },
          ),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      ),
    );
    vi.stubGlobal("fetch", fetchMock);

    const onSelect = vi.fn();
    const { container } = render(
      <EditorStage
        clipId="clip-1"
        docRevision={1}
        flushNow={vi.fn().mockResolvedValue(true)}
        doc={makeDoc()}
        ctx={defaultCtx}
        playback={makePlayback({ outTime: 2.5 })}
        selection={{ kind: "hook" }}
        onSelect={onSelect}
        safeArea={false}
        onToggleSafeArea={vi.fn()}
      />,
    );

    // Before preview: selection handles and outline are visible
    expect(container.querySelectorAll("[data-handle='resize']").length).toBe(4);
    expect(container.querySelectorAll(".editor-stage-el.is-selected").length).toBe(1);

    const canvas = container.querySelector(".editor-stage-canvas") as HTMLElement;
    const lbl = container.querySelector(".clip-label-overlay") as HTMLElement;
    const mockRect = (el: Element | null, left: number, top: number, width: number, height: number) => {
      if (!el) return;
      Object.defineProperty(el, "getBoundingClientRect", {
        configurable: true,
        value: () => ({ left, top, right: left + width, bottom: top + height, width, height }),
      });
    };
    mockRect(canvas, 0, 0, 360, 640);
    mockRect(lbl, 120, 200, 120, 48);

    // Hover mouse 700ms on canvas -> preview video appears & handles + selection outline hide
    const moveEv = new MouseEvent("pointermove", { bubbles: true, clientX: 180, clientY: 224 });
    Object.defineProperty(moveEv, "pointerType", { value: "mouse", configurable: true });
    act(() => {
      canvas.dispatchEvent(moveEv);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(700);
    });

    const previewWrap = container.querySelector(".editor-render-preview") as HTMLElement | null;
    expect(previewWrap).not.toBeNull();
    const videoEl = previewWrap?.querySelector("video") as HTMLVideoElement | null;
    expect(videoEl).not.toBeNull();
    expect(videoEl?.muted).toBe(true);
    expect(videoEl?.playsInline).toBe(true);
    expect(videoEl?.getAttribute("src")).toBe("/api/clips/clip-1/preview/0123456789abcdef/video");
    expect(container.querySelector(".editor-render-preview-badge")?.textContent).toBe("Hasil render");
    expect(container.querySelectorAll("[data-handle='resize']").length).toBe(0);
    expect(container.querySelectorAll(".editor-stage-el.is-selected").length).toBe(0);

    // pointerdown while preview is visible hides preview AND selects label underneath via V13c hitStack
    fireEvent(canvas, new MouseEvent("pointerdown", { bubbles: true, clientX: 180, clientY: 224, button: 0 }));
    fireEvent(window, new MouseEvent("pointerup", { bubbles: true, clientX: 180, clientY: 224 }));
    expect(container.querySelector(".editor-render-preview")).toBeNull();
    expect(onSelect).toHaveBeenCalledWith({ kind: "overlay", id: "lbl-1" });

    playSpy.mockRestore();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });
});

describe("EditorStage V15b color filter", () => {
  it("filtered segment applies svg filter to video and blur canvas", async () => {
    const { colorMatrix } = await import("../editor/colorFilter");
    const warm = { brightness: 5, contrast: 0, saturation: 10, temperature: 40 };
    const doc = makeDoc({
      style: {
        ...makeDoc().style,
        color_filter: warm,
      },
      layout_segments: [
        { start: 0, end: 10, layout: "fit_blur", params: { y: 0, scale: 1 }, piece_index: 0, user_override: false },
      ],
    });
    const { container } = render(
      <EditorStage
        doc={doc}
        ctx={defaultCtx}
        playback={makePlayback({ outTime: 2.0 })}
        selection={null}
        onSelect={vi.fn()}
        safeArea={false}
        onToggleSafeArea={vi.fn()}
      />,
    );
    const filterEl = container.querySelector("svg filter");
    expect(filterEl).not.toBeNull();
    expect(filterEl?.getAttribute("color-interpolation-filters")).toBe("sRGB");
    const matrixEl = filterEl?.querySelector("feColorMatrix");
    expect(matrixEl?.getAttribute("type")).toBe("matrix");
    expect(matrixEl?.getAttribute("values")).toBe(colorMatrix(warm).join(" "));

    const filterId = filterEl?.getAttribute("id");
    expect(filterId).toBeTruthy();
    const video = container.querySelector("video") as HTMLVideoElement;
    const canvas = container.querySelector("canvas.clip-source-backdrop") as HTMLCanvasElement;
    expect(video.style.filter).toContain(`url(#${filterId})`);
    expect(canvas.style.filter).toContain(`url(#${filterId})`);
  });

  it("neutral segment has no filter attribute", () => {
    const warm = { brightness: 5, contrast: 0, saturation: 10, temperature: 40 };
    const doc = makeDoc({
      style: {
        ...makeDoc().style,
        color_filter: warm,
      },
      layout_segments: [
        { start: 0, end: 5, layout: "fit_blur", params: {}, piece_index: 0, user_override: false },
        {
          start: 5,
          end: 10,
          layout: "fit_blur",
          params: {},
          piece_index: 0,
          user_override: false,
          color: { mode: "none" },
        },
      ],
    });
    const { container, rerender } = render(
      <EditorStage
        doc={doc}
        ctx={defaultCtx}
        playback={makePlayback({ outTime: 2.0 })}
        selection={null}
        onSelect={vi.fn()}
        safeArea={false}
        onToggleSafeArea={vi.fn()}
      />,
    );
    expect((container.querySelector("video") as HTMLVideoElement).style.filter).toContain("url(#");

    rerender(
      <EditorStage
        doc={doc}
        ctx={defaultCtx}
        playback={makePlayback({ outTime: 7.0 })}
        selection={null}
        onSelect={vi.fn()}
        safeArea={false}
        onToggleSafeArea={vi.fn()}
      />,
    );
    const video = container.querySelector("video") as HTMLVideoElement;
    const canvas = container.querySelector("canvas.clip-source-backdrop") as HTMLCanvasElement;
    expect(video.style.filter).toBe("");
    expect(canvas.style.filter).toBe("");
    expect(container.querySelector("svg filter")).toBeNull();
  });

  it("fit_solid backdrop is not filtered", () => {
    const doc = makeDoc({
      style: {
        ...makeDoc().style,
        color_filter: { brightness: 15, contrast: 5, saturation: 10, temperature: 0 },
      },
      layout_segments: [
        {
          start: 0,
          end: 10,
          layout: "fit_solid",
          params: { y: -0.15, scale: 1, color: "#112233" },
          piece_index: 0,
          user_override: true,
        },
      ],
    });
    const { container } = render(
      <EditorStage
        doc={doc}
        ctx={defaultCtx}
        playback={makePlayback({ outTime: 1.0 })}
        selection={null}
        onSelect={vi.fn()}
        safeArea={false}
        onToggleSafeArea={vi.fn()}
      />,
    );
    const video = container.querySelector("video") as HTMLVideoElement;
    const backdrop = container.querySelector("canvas.clip-source-backdrop") as HTMLCanvasElement;
    expect(video.style.filter).toContain("url(#");
    expect(backdrop.style.filter).toBe("");
    expect(backdrop.classList.contains("is-solid")).toBe(true);
  });

  it("text overlays and render preview layer are not filtered", async () => {
    vi.useFakeTimers();
    const playSpy = vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(() => Promise.resolve());
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation((url: string) =>
        Promise.resolve(
          new Response(
            JSON.stringify(
              url.includes("/api/system/fonts")
                ? { fonts: [] }
                : {
                    state: "ready",
                    key: "0123456789abcdef",
                    window_start: 0,
                    window_end: 8,
                    url: "/api/clips/clip-1/preview/0123456789abcdef/video",
                  },
            ),
            { status: 200, headers: { "Content-Type": "application/json" } },
          ),
        ),
      ),
    );
    const doc = makeDoc({
      style: {
        ...makeDoc().style,
        color_filter: { brightness: 5, contrast: 0, saturation: 10, temperature: 40 },
      },
    });
    const { container } = render(
      <EditorStage
        clipId="clip-1"
        docRevision={1}
        flushNow={vi.fn().mockResolvedValue(true)}
        doc={doc}
        ctx={defaultCtx}
        playback={makePlayback({ outTime: 2.5 })}
        selection={null}
        onSelect={vi.fn()}
        safeArea={false}
        onToggleSafeArea={vi.fn()}
      />,
    );
    const hook = container.querySelector(".clip-hook-overlay") as HTMLElement;
    const sub = container.querySelector(".clip-subtitle-overlay") as HTMLElement;
    const lbl = container.querySelector(".clip-label-overlay") as HTMLElement;
    const logo = container.querySelector(".editor-stage-logo") as HTMLElement;
    expect((container.querySelector("video") as HTMLVideoElement).style.filter).toContain("url(#");
    expect(hook.style.filter).toBe("");
    expect(sub.style.filter).toBe("");
    expect(lbl.style.filter).toBe("");
    expect(logo.style.filter).toBe("");

    const canvas = container.querySelector(".editor-stage-canvas") as HTMLElement;
    const moveEv = new MouseEvent("pointermove", { bubbles: true, clientX: 50, clientY: 50 });
    Object.defineProperty(moveEv, "pointerType", { value: "mouse", configurable: true });
    act(() => {
      canvas.dispatchEvent(moveEv);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(700);
    });
    const previewVideo = container.querySelector(".editor-render-preview video") as HTMLVideoElement;
    expect(previewVideo).not.toBeNull();
    expect(previewVideo.style.filter).toBe("");

    playSpy.mockRestore();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("showOriginal removes the filter", () => {
    const doc = makeDoc({
      style: {
        ...makeDoc().style,
        color_filter: { brightness: 5, contrast: 0, saturation: 10, temperature: 40 },
      },
    });
    const { container, rerender } = render(
      <EditorStage
        doc={doc}
        ctx={defaultCtx}
        playback={makePlayback({ outTime: 1.0 })}
        selection={null}
        onSelect={vi.fn()}
        safeArea={false}
        onToggleSafeArea={vi.fn()}
        showOriginal={false}
      />,
    );
    expect((container.querySelector("video") as HTMLVideoElement).style.filter).toContain("url(#");

    rerender(
      <EditorStage
        doc={doc}
        ctx={defaultCtx}
        playback={makePlayback({ outTime: 1.0 })}
        selection={null}
        onSelect={vi.fn()}
        safeArea={false}
        onToggleSafeArea={vi.fn()}
        showOriginal={true}
      />,
    );
    expect((container.querySelector("video") as HTMLVideoElement).style.filter).toBe("");
    expect((container.querySelector("canvas.clip-source-backdrop") as HTMLCanvasElement).style.filter).toBe("");
  });

  it("filter id is unique per stage instance", () => {
    const doc = makeDoc({
      style: {
        ...makeDoc().style,
        color_filter: { brightness: 5, contrast: 0, saturation: 10, temperature: 40 },
      },
    });
    const { container } = render(
      <>
        <EditorStage
          doc={doc}
          ctx={defaultCtx}
          playback={makePlayback({ outTime: 1.0 })}
          selection={null}
          onSelect={vi.fn()}
          safeArea={false}
          onToggleSafeArea={vi.fn()}
        />
        <EditorStage
          doc={doc}
          ctx={defaultCtx}
          playback={makePlayback({ outTime: 1.0 })}
          selection={null}
          onSelect={vi.fn()}
          safeArea={false}
          onToggleSafeArea={vi.fn()}
        />
      </>,
    );
    const filters = container.querySelectorAll("svg filter");
    expect(filters).toHaveLength(2);
    const id1 = filters[0].getAttribute("id");
    const id2 = filters[1].getAttribute("id");
    expect(id1).toBeTruthy();
    expect(id2).toBeTruthy();
    expect(id1).not.toBe(id2);
  });

  it("reset to project style keeps project filter on stage", () => {
    const doc = makeDoc({ style: {} });
    const projectStyle = {
      color_filter: { brightness: 5, contrast: 0, saturation: 10, temperature: 40 },
    };
    const { container } = render(
      <EditorStage
        doc={doc}
        ctx={defaultCtx}
        playback={makePlayback({ outTime: 1.0 })}
        projectStyle={projectStyle}
        selection={null}
        onSelect={vi.fn()}
        safeArea={false}
        onToggleSafeArea={vi.fn()}
      />,
    );
    const filterEl = container.querySelector("svg filter");
    expect(filterEl).not.toBeNull();
    expect((container.querySelector("video") as HTMLVideoElement).style.filter).toBe(
      `url(#${filterEl?.getAttribute("id")})`,
    );
  });

  it("V15c: renders hollow/filled shapes as SVG, stickers as img, and orders handles per shape kind", () => {
    const doc = makeDoc({
      overlays: [
        {
          id: "sh-late",
          type: "shape",
          start: 2,
          end: 6,
          x: 0.5,
          y: 0.4,
          rotation: 30,
          style: {
            shape: "rect",
            w: 300,
            h: 200,
            fill: null,
            outline_color: "#FF3B3B",
            outline_width: 8,
            opacity: 0.6,
          },
        },
        {
          id: "sh-line",
          type: "shape",
          start: 0,
          end: 6,
          x: 0.5,
          y: 0.6,
          rotation: 0,
          style: {
            shape: "line",
            w: 320,
            h: 8,
            fill: "#FF3B3B",
            outline_color: "#FFFFFF",
            outline_width: 0,
            opacity: 1,
          },
        },
        {
          id: "stk-1",
          type: "sticker",
          start: 1,
          end: 5,
          x: 0.3,
          y: 0.3,
          rotation: 20,
          source: { kind: "asset", asset_id: "img-99", aspect: 2 },
          style: { size: 240, opacity: 0.7 },
        },
      ],
    });
    const { container, rerender } = render(
      <EditorStage
        doc={doc}
        ctx={defaultCtx}
        playback={makePlayback({ outTime: 2.5 })}
        selection={{ kind: "overlay", id: "sh-late" }}
        onSelect={vi.fn()}
        safeArea={false}
        onToggleSafeArea={vi.fn()}
      />,
    );

    const shEl = container.querySelector('[data-stage-key="overlay:sh-late"]') as HTMLElement;
    expect(shEl).not.toBeNull();
    expect(shEl.style.transform).toContain("rotate(-30deg)");
    const shPath = shEl.querySelector("svg path");
    expect(shPath?.getAttribute("fill")).toBe("#FF3B3B");
    expect(shPath?.getAttribute("fill-rule")).toBe("nonzero");
    // 4 corners + 4 sides + rotate handle
    expect(shEl.querySelectorAll('[data-handle="resize"]')).toHaveLength(8);
    expect(shEl.querySelector('[data-handle="rotate"]')).not.toBeNull();

    // Earlier-start sh-line appears before sh-late in DOM so later start stays on top
    const shapes = Array.from(container.querySelectorAll(".editor-stage-shape"));
    expect(shapes.map((el) => el.getAttribute("data-stage-key"))).toEqual([
      "overlay:sh-line",
      "overlay:sh-late",
    ]);

    const stkImg = container.querySelector('[data-stage-key="overlay:stk-1"] img') as HTMLImageElement;
    expect(stkImg).not.toBeNull();
    expect(stkImg.getAttribute("src")).toBe("/api/assets/img-99/file");
    expect((stkImg.parentElement as HTMLElement).style.opacity).toBe("0.7");

    // Selecting line shows only 2 endpoint handles + rotate handle
    rerender(
      <EditorStage
        doc={doc}
        ctx={defaultCtx}
        playback={makePlayback({ outTime: 2.5 })}
        selection={{ kind: "overlay", id: "sh-line" }}
        onSelect={vi.fn()}
        safeArea={false}
        onToggleSafeArea={vi.fn()}
      />,
    );
    const lineEl = container.querySelector('[data-stage-key="overlay:sh-line"]') as HTMLElement;
    expect(lineEl.querySelectorAll('[data-handle="resize"]')).toHaveLength(2);
    expect(lineEl.querySelector('[data-handle="rotate"]')).not.toBeNull();
  });

  it("drop sticker mime adds shape at drop point", () => {
    const dispatch = vi.fn();
    const onSelect = vi.fn();
    const { container } = render(
      <EditorStage
        doc={makeDoc({ overlays: [] })}
        ctx={defaultCtx}
        playback={makePlayback({ outTime: 4 })}
        selection={null}
        onSelect={onSelect}
        dispatch={dispatch}
        safeArea={false}
        onToggleSafeArea={vi.fn()}
      />,
    );
    const canvas = container.querySelector(".editor-stage-canvas") as HTMLElement;
    Object.defineProperty(canvas, "getBoundingClientRect", {
      configurable: true,
      value: () => ({ left: 0, top: 0, width: 360, height: 640, right: 360, bottom: 640 }),
    });
    const dragOverEv = new Event("dragover", { bubbles: true, cancelable: true });
    Object.defineProperty(dragOverEv, "dataTransfer", {
      value: { types: ["application/x-kliplah-sticker"] },
    });
    fireEvent(canvas, dragOverEv);
    expect(dragOverEv.defaultPrevented).toBe(true);

    const dropEv = new MouseEvent("drop", { bubbles: true, cancelable: true, clientX: 90, clientY: 320 });
    Object.defineProperty(dropEv, "dataTransfer", {
      value: {
        types: ["application/x-kliplah-sticker"],
        getData: (t: string) =>
          t === "application/x-kliplah-sticker" ? JSON.stringify({ kind: "shape", shape: "check" }) : "",
      },
    });
    fireEvent(canvas, dropEv);
    expect(dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "addShape",
        shape: "check",
        t: 4,
        x: 0.25,
        y: 0.5,
        id: expect.any(String),
      }),
    );
    expect(onSelect).toHaveBeenCalledWith({ kind: "overlay", id: expect.any(String) });
  });

  it("drop emoji sticker adds sticker at drop point", () => {
    const dispatch = vi.fn();
    const onSelect = vi.fn();
    const { container } = render(
      <EditorStage
        doc={makeDoc({ overlays: [] })}
        ctx={defaultCtx}
        playback={makePlayback({ outTime: 2 })}
        selection={null}
        onSelect={onSelect}
        dispatch={dispatch}
        safeArea={false}
        onToggleSafeArea={vi.fn()}
      />,
    );
    const canvas = container.querySelector(".editor-stage-canvas") as HTMLElement;
    Object.defineProperty(canvas, "getBoundingClientRect", {
      configurable: true,
      value: () => ({ left: 0, top: 0, width: 360, height: 640, right: 360, bottom: 640 }),
    });
    const payload = { kind: "sticker", source: { kind: "emoji", emoji: "😂" }, size: 160 };
    const dropEv = new MouseEvent("drop", { bubbles: true, cancelable: true, clientX: 270, clientY: 160 });
    Object.defineProperty(dropEv, "dataTransfer", {
      value: {
        types: ["application/x-kliplah-sticker"],
        getData: (t: string) => (t === "application/x-kliplah-sticker" ? JSON.stringify(payload) : ""),
      },
    });
    fireEvent(canvas, dropEv);
    expect(dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "addSticker",
        source: { kind: "emoji", emoji: "😂" },
        size: 160,
        t: 2,
        x: 0.75,
        y: 0.25,
        id: expect.any(String),
      }),
    );
  });

  it("drop ignored per cap and drop accepted for non-full type", () => {
    const dispatch = vi.fn();
    const stickers20 = Array.from({ length: 20 }, (_, i) => ({
      id: `st-${i}`,
      type: "sticker" as const,
      start: 0,
      end: 3,
      x: 0.5,
      y: 0.5,
      rotation: 0,
      source: { kind: "emoji" as const, emoji: "😂" },
      style: { size: 160, opacity: 1 },
    }));
    const shapes30 = Array.from({ length: 30 }, (_, i) => ({
      id: `sh-${i}`,
      type: "shape" as const,
      start: 0,
      end: 3,
      x: 0.5,
      y: 0.5,
      rotation: 0,
      style: { shape: "rect", w: 200, h: 120, fill: "#FFD400", outline_color: "#FFFFFF", outline_width: 0, opacity: 1 },
    }));
    const { container, rerender } = render(
      <EditorStage
        doc={makeDoc({ overlays: stickers20 })}
        ctx={defaultCtx}
        playback={makePlayback({ outTime: 1 })}
        selection={null}
        onSelect={vi.fn()}
        dispatch={dispatch}
        safeArea={false}
        onToggleSafeArea={vi.fn()}
      />,
    );
    const canvas = container.querySelector(".editor-stage-canvas") as HTMLElement;
    const setRect = (el: HTMLElement) => {
      Object.defineProperty(el, "getBoundingClientRect", {
        configurable: true,
        value: () => ({ left: 0, top: 0, width: 360, height: 640, right: 360, bottom: 640 }),
      });
    };
    setRect(canvas);
    const fireDrop = (payload: unknown) => {
      const dropEv = new MouseEvent("drop", { bubbles: true, cancelable: true, clientX: 180, clientY: 320 });
      Object.defineProperty(dropEv, "dataTransfer", {
        value: {
          types: ["application/x-kliplah-sticker"],
          getData: () => JSON.stringify(payload),
        },
      });
      fireEvent(canvas, dropEv);
    };

    // At 20 stickers cap: sticker drop ignored, shape drop STILL allowed
    fireDrop({ kind: "sticker", source: { kind: "emoji", emoji: "😂" }, size: 160 });
    expect(dispatch).not.toHaveBeenCalled();
    fireDrop({ kind: "shape", shape: "rect" });
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({ type: "addShape", shape: "rect" }));

    // At 30 shapes cap: shape drop ignored, sticker drop STILL allowed
    dispatch.mockClear();
    rerender(
      <EditorStage
        doc={makeDoc({ overlays: shapes30 })}
        ctx={defaultCtx}
        playback={makePlayback({ outTime: 1 })}
        selection={null}
        onSelect={vi.fn()}
        dispatch={dispatch}
        safeArea={false}
        onToggleSafeArea={vi.fn()}
      />,
    );
    setRect(container.querySelector(".editor-stage-canvas") as HTMLElement);
    fireDrop({ kind: "shape", shape: "rect" });
    expect(dispatch).not.toHaveBeenCalled();
    fireDrop({ kind: "sticker", source: { kind: "emoji", emoji: "😂" }, size: 160 });
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({ type: "addSticker" }));
  });

  it("drop asset sticker forwards source size and aspect, and drop ignored when locked", () => {
    const dispatch = vi.fn();
    const onSelect = vi.fn();
    const { container, rerender } = render(
      <EditorStage
        doc={makeDoc({ overlays: [] })}
        ctx={defaultCtx}
        playback={makePlayback({ outTime: 3 })}
        selection={null}
        onSelect={onSelect}
        dispatch={dispatch}
        locked={false}
        safeArea={false}
        onToggleSafeArea={vi.fn()}
      />,
    );
    const canvas = container.querySelector(".editor-stage-canvas") as HTMLElement;
    Object.defineProperty(canvas, "getBoundingClientRect", {
      configurable: true,
      value: () => ({ left: 0, top: 0, width: 360, height: 640, right: 360, bottom: 640 }),
    });
    const payload = {
      kind: "sticker",
      source: { kind: "asset", asset_id: "ast-9", aspect: 0.75, extra: "drop-me" },
      size: 320,
      bogus: 123,
    };
    const dropEv = new MouseEvent("drop", { bubbles: true, cancelable: true, clientX: 90, clientY: 480 });
    Object.defineProperty(dropEv, "dataTransfer", {
      value: {
        types: ["application/x-kliplah-sticker"],
        getData: (t: string) => (t === "application/x-kliplah-sticker" ? JSON.stringify(payload) : ""),
      },
    });
    fireEvent(canvas, dropEv);
    expect(dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "addSticker",
        source: { kind: "asset", asset_id: "ast-9", aspect: 0.75 },
        size: 320,
        t: 3,
        x: 0.25,
        y: 0.75,
      }),
    );

    // Locked ignores dragOver and drop
    dispatch.mockClear();
    rerender(
      <EditorStage
        doc={makeDoc({ overlays: [] })}
        ctx={defaultCtx}
        playback={makePlayback({ outTime: 3 })}
        selection={null}
        onSelect={onSelect}
        dispatch={dispatch}
        locked={true}
        safeArea={false}
        onToggleSafeArea={vi.fn()}
      />,
    );
    const dragOverEv = new Event("dragover", { bubbles: true, cancelable: true });
    Object.defineProperty(dragOverEv, "dataTransfer", {
      value: { types: ["application/x-kliplah-sticker"] },
    });
    fireEvent(canvas, dragOverEv);
    expect(dragOverEv.defaultPrevented).toBe(false);
    fireEvent(canvas, dropEv);
    expect(dispatch).not.toHaveBeenCalled();
  });

  it("ignores malformed sticker drop payloads without calling dispatch or crashing", () => {
    const dispatch = vi.fn();
    const { container } = render(
      <EditorStage
        doc={makeDoc({ overlays: [] })}
        ctx={defaultCtx}
        playback={makePlayback({ outTime: 2 })}
        selection={null}
        onSelect={vi.fn()}
        dispatch={dispatch}
        safeArea={false}
        onToggleSafeArea={vi.fn()}
      />,
    );
    const canvas = container.querySelector(".editor-stage-canvas") as HTMLElement;
    Object.defineProperty(canvas, "getBoundingClientRect", {
      configurable: true,
      value: () => ({ left: 0, top: 0, width: 360, height: 640, right: 360, bottom: 640 }),
    });
    const invalidRawPayloads = [
      "{not-json",
      JSON.stringify({ kind: "sticker", source: { kind: "emoji" } }),
      JSON.stringify({ kind: "sticker", source: { kind: "emoji", emoji: "   " } }),
      JSON.stringify({ kind: "sticker", source: { kind: "asset", asset_id: "a1" } }),
      JSON.stringify({ kind: "sticker", source: { kind: "asset", asset_id: "a1", aspect: 0 } }),
      JSON.stringify({ kind: "sticker", source: { kind: "asset", asset_id: "", aspect: 1.5 } }),
      JSON.stringify({ kind: "shape", shape: "unknown_kind" }),
    ];
    for (const raw of invalidRawPayloads) {
      const dropEv = new MouseEvent("drop", { bubbles: true, cancelable: true, clientX: 180, clientY: 320 });
      Object.defineProperty(dropEv, "dataTransfer", {
        value: { types: ["application/x-kliplah-sticker"], getData: () => raw },
      });
      fireEvent(canvas, dropEv);
    }
    expect(dispatch).not.toHaveBeenCalled();
  });

  it("missing image shows Gambar tidak ditemukan", () => {
    const doc = makeDoc({
      overlays: [
        {
          id: "stk-missing",
          type: "sticker",
          start: 0,
          end: 5,
          x: 0.5,
          y: 0.5,
          rotation: 0,
          source: { kind: "asset", asset_id: "lost-id", aspect: 1.5 },
          style: { size: 240, opacity: 1, animation: null },
        },
      ],
    });
    const { container } = render(
      <EditorStage
        doc={doc}
        ctx={defaultCtx}
        playback={makePlayback({ outTime: 1 })}
        selection={null}
        onSelect={vi.fn()}
        safeArea={false}
        onToggleSafeArea={vi.fn()}
      />,
    );
    const img = container.querySelector('[data-stage-key="overlay:stk-missing"] img') as HTMLImageElement;
    expect(img).not.toBeNull();
    fireEvent.error(img);
    expect(container.querySelector(".editor-stage-sticker-broken")?.textContent).toBe("Gambar tidak ditemukan");
  });

  it("slide moves along screen axes for rotated shape", () => {
    const doc = makeDoc({
      overlays: [
        {
          id: "sh-rot-slide",
          type: "shape",
          start: 1,
          end: 5,
          x: 0.5,
          y: 0.5,
          rotation: 30,
          style: {
            shape: "check",
            w: 220,
            h: 180,
            fill: "#22C55E",
            outline_color: "#FFFFFF",
            outline_width: 6,
            opacity: 1,
            animation: { in: "slide_left", out: "none" },
          },
        },
      ],
    });
    const { container } = render(
      <EditorStage
        doc={doc}
        ctx={defaultCtx}
        playback={makePlayback({ outTime: 1.08 })}
        selection={null}
        onSelect={vi.fn()}
        safeArea={false}
        onToggleSafeArea={vi.fn()}
      />,
    );
    const outer = container.querySelector('[data-stage-key="overlay:sh-rot-slide"]') as HTMLElement;
    expect(outer.style.transform).toContain("rotate(-30deg)");
    const inner = outer.querySelector(".editor-stage-shape-inner") as HTMLElement;
    expect(inner.style.transform).toMatch(/^rotate\(30deg\) translate\(.*\) rotate\(-30deg\)/);
  });

  it("layer order logo < sticker < shape < hook < subtitle < label", async () => {
    const fs = await import("node:fs");
    const path = await import("node:path");
    const css = fs.readFileSync(path.resolve(__dirname, "../styles/global.css"), "utf-8");
    const zOf = (selector: string) => {
      const m = css.match(new RegExp(`${selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}[^}]*z-index:\\s*(\\d+)`));
      return m ? Number(m[1]) : -1;
    };
    const zLogo = zOf(".editor-stage-canvas .editor-stage-logo");
    const zLegacyEmoji = zOf(".editor-stage-canvas .editor-stage-legacy-emoji");
    const zSticker = zOf(".editor-stage-canvas .editor-stage-sticker");
    const zShape = zOf(".editor-stage-canvas .editor-stage-shape");
    const zHook = zOf(".editor-stage-canvas .clip-hook-overlay");
    const zSub = zOf(".editor-stage-canvas .clip-subtitle-overlay");
    const zLabel = zOf(".editor-stage-canvas .clip-label-overlay");
    expect(zLogo).toBeGreaterThan(0);
    expect(zLogo).toBeLessThan(zLegacyEmoji);
    expect(zLegacyEmoji).toBeLessThan(zSticker);
    expect(zSticker).toBeLessThan(zShape);
    expect(zShape).toBeLessThan(zHook);
    expect(zHook).toBeLessThan(zSub);
    expect(zSub).toBeLessThan(zLabel);
  });

  it("rotate handle ccw for new elements", () => {
    const preview = vi.fn();
    const commit = vi.fn();
    const doc = makeDoc({
      overlays: [
        {
          id: "sh-r",
          type: "shape",
          start: 0,
          end: 5,
          x: 0.5,
          y: 0.5,
          rotation: 0,
          style: { shape: "arrow", w: 192, h: 160, fill: "#FF3B3B", outline_color: "#FFFFFF", outline_width: 6, opacity: 1 },
        },
      ],
    });
    const { container } = render(
      <EditorStage
        doc={doc}
        ctx={defaultCtx}
        playback={makePlayback({ outTime: 1 })}
        selection={{ kind: "overlay", id: "sh-r" }}
        onSelect={vi.fn()}
        preview={preview}
        commit={commit}
        safeArea={false}
        onToggleSafeArea={vi.fn()}
      />,
    );
    const shEl = container.querySelector('[data-stage-key="overlay:sh-r"]') as HTMLElement;
    Object.defineProperty(shEl, "getBoundingClientRect", {
      configurable: true,
      value: () => ({ left: 150, top: 250, width: 100, height: 100, right: 250, bottom: 350 }),
    });
    const rotHandle = shEl.querySelector('[data-handle="rotate"]') as HTMLElement;
    // Start top (cx=200, cy=250 -> angle -90), drag counter-clockwise to left (cx=150, cy=300 -> angle 180): +90 CCW
    fireEvent(rotHandle, new MouseEvent("pointerdown", { bubbles: true, clientX: 200, clientY: 250, button: 0 }));
    fireEvent(window, new MouseEvent("pointermove", { bubbles: true, clientX: 150, clientY: 300 }));
    fireEvent(window, new MouseEvent("pointerup", { bubbles: true, clientX: 150, clientY: 300 }));
    expect(preview).toHaveBeenCalledWith({
      type: "updateOverlay",
      id: "sh-r",
      patch: { rotation: 90 },
    });
  });

  it("clockwise rotate drag on legacy emoji increases rotation", () => {
    const preview = vi.fn();
    const commit = vi.fn();
    const doc = makeDoc({
      overlays: [
        {
          id: "em-old",
          type: "emoji",
          start: 0,
          end: 5,
          x: 0.5,
          y: 0.5,
          rotation: 10,
          emoji: "🔥",
          style: { size: 160 },
        },
      ],
    });
    const { container } = render(
      <EditorStage
        doc={doc}
        ctx={defaultCtx}
        playback={makePlayback({ outTime: 1 })}
        selection={{ kind: "overlay", id: "em-old" }}
        onSelect={vi.fn()}
        preview={preview}
        commit={commit}
        safeArea={false}
        onToggleSafeArea={vi.fn()}
      />,
    );
    const emEl = container.querySelector('[data-stage-key="overlay:em-old"]') as HTMLElement;
    Object.defineProperty(emEl, "getBoundingClientRect", {
      configurable: true,
      value: () => ({ left: 150, top: 250, width: 100, height: 100, right: 250, bottom: 350 }),
    });
    const rotHandle = emEl.querySelector('[data-handle="rotate"]') as HTMLElement;
    // Center=(200,300). Top=(200,250) -> Right=(250,300) is +90 deg clockwise -> rotation increases 10 -> 100
    fireEvent(rotHandle, new MouseEvent("pointerdown", { bubbles: true, clientX: 200, clientY: 250, button: 0 }));
    fireEvent(window, new MouseEvent("pointermove", { bubbles: true, clientX: 250, clientY: 300 }));
    fireEvent(window, new MouseEvent("pointerup", { bubbles: true, clientX: 250, clientY: 300 }));
    expect(preview).toHaveBeenCalledWith({
      type: "updateOverlay",
      id: "em-old",
      patch: { rotation: 100 },
    });
  });

  it("side handle changes one dimension", () => {
    const preview = vi.fn();
    const commit = vi.fn();
    const doc = makeDoc({
      overlays: [
        {
          id: "sh-side",
          type: "shape",
          start: 0,
          end: 5,
          x: 0.5,
          y: 0.5,
          rotation: 0,
          style: { shape: "rect", w: 300, h: 200, fill: "#FFD400", outline_color: "#FFFFFF", outline_width: 0, opacity: 1 },
        },
      ],
    });
    const { container } = render(
      <EditorStage
        doc={doc}
        ctx={defaultCtx}
        playback={makePlayback({ outTime: 1 })}
        selection={{ kind: "overlay", id: "sh-side" }}
        onSelect={vi.fn()}
        preview={preview}
        commit={commit}
        safeArea={false}
        onToggleSafeArea={vi.fn()}
      />,
    );
    const canvas = container.querySelector(".editor-stage-canvas") as HTMLElement;
    Object.defineProperty(canvas, "getBoundingClientRect", {
      configurable: true,
      value: () => ({ left: 0, top: 0, width: 540, height: 960, right: 540, bottom: 960 }),
    });
    const shEl = container.querySelector('[data-stage-key="overlay:sh-side"]') as HTMLElement;
    Object.defineProperty(shEl, "getBoundingClientRect", {
      configurable: true,
      value: () => ({ left: 195, top: 430, width: 150, height: 100, right: 345, bottom: 530 }),
    });
    const eHandle = shEl.querySelector('[data-corner="e"]') as HTMLElement;
    // +25px on 540w screen = +50 canvas px -> symmetric w: 300 + 2*50 = 400, h stays 200
    fireEvent(eHandle, new MouseEvent("pointerdown", { bubbles: true, clientX: 345, clientY: 480, button: 0 }));
    fireEvent(window, new MouseEvent("pointermove", { bubbles: true, clientX: 370, clientY: 500 }));
    fireEvent(window, new MouseEvent("pointerup", { bubbles: true, clientX: 370, clientY: 500 }));
    expect(preview).toHaveBeenCalledWith({
      type: "updateOverlay",
      id: "sh-side",
      patch: { style: expect.objectContaining({ w: 400, h: 200 }) },
    });
  });

  it("line end handle resizes line length symmetrically around center", () => {
    const preview = vi.fn();
    const commit = vi.fn();
    const doc = makeDoc({
      overlays: [
        {
          id: "sh-ln",
          type: "shape",
          start: 0,
          end: 5,
          x: 0.5,
          y: 0.5,
          rotation: 0,
          style: { shape: "line", w: 400, h: 12, fill: "#FF3B3B", outline_color: "#FFFFFF", outline_width: 0, opacity: 1 },
        },
      ],
    });
    const { container } = render(
      <EditorStage
        doc={doc}
        ctx={defaultCtx}
        playback={makePlayback({ outTime: 1 })}
        selection={{ kind: "overlay", id: "sh-ln" }}
        onSelect={vi.fn()}
        preview={preview}
        commit={commit}
        safeArea={false}
        onToggleSafeArea={vi.fn()}
      />,
    );
    const canvas = container.querySelector(".editor-stage-canvas") as HTMLElement;
    Object.defineProperty(canvas, "getBoundingClientRect", {
      configurable: true,
      value: () => ({ left: 0, top: 0, width: 540, height: 960, right: 540, bottom: 960 }),
    });
    const lnEl = container.querySelector('[data-stage-key="overlay:sh-ln"]') as HTMLElement;
    Object.defineProperty(lnEl, "getBoundingClientRect", {
      configurable: true,
      value: () => ({ left: 170, top: 477, width: 200, height: 6, right: 370, bottom: 483 }),
    });
    const eHandle = lnEl.querySelector('[data-corner="e"]') as HTMLElement;
    expect(eHandle).not.toBeNull();
    fireEvent(eHandle, new MouseEvent("pointerdown", { bubbles: true, clientX: 370, clientY: 480, button: 0 }));
    fireEvent(window, new MouseEvent("pointermove", { bubbles: true, clientX: 395, clientY: 500 }));
    fireEvent(window, new MouseEvent("pointerup", { bubbles: true, clientX: 395, clientY: 500 }));
    expect(preview).toHaveBeenCalledWith({
      type: "updateOverlay",
      id: "sh-ln",
      patch: { style: expect.objectContaining({ w: 500, h: 12 }) },
    });
    // Symmetric resize around fixed center x=0.5 (both ends move +/-50 canvas px from center 540: 340..740 -> 290..790)
    const callPatch = preview.mock.calls[0][0].patch;
    expect(callPatch.x).toBeUndefined();
    const newCenterPx = (callPatch.x ?? doc.overlays[0].x) * 1080;
    expect(newCenterPx - callPatch.style.w / 2).toBe(290);
    expect(newCenterPx + callPatch.style.w / 2).toBe(790);
  });

  it("filled shape strokeWidth compensates animation scale (outline_width*2/scale)", () => {
    // At outTime=1.18 during 0.26s "pop" animation (keyframes 0@0.75 -> 0.7@1.08 -> 1.0@1.0), scale at 0.18/0.26 ~= 1.08
    // Or pick in="zoom" (scale 0.85 -> 1.0) at start -> scale 0.85 -> strokeWidth = outline*2 / 0.85
    const doc = makeDoc({
      overlays: [
        {
          id: "sh-stroke",
          type: "shape",
          start: 1,
          end: 5,
          x: 0.5,
          y: 0.5,
          rotation: 0,
          style: {
            shape: "arrow",
            w: 192,
            h: 160,
            fill: "#FF3B3B",
            outline_color: "#FFFFFF",
            outline_width: 10,
            opacity: 1,
            animation: { in: "zoom", out: "none" },
          },
        },
      ],
    });
    const { container } = render(
      <EditorStage
        doc={doc}
        ctx={defaultCtx}
        playback={makePlayback({ outTime: 1.0 })}
        selection={null}
        onSelect={vi.fn()}
        safeArea={false}
        onToggleSafeArea={vi.fn()}
      />,
    );
    const pathEl = container.querySelector('[data-stage-key="overlay:sh-stroke"] svg path') as SVGPathElement;
    expect(pathEl).not.toBeNull();
    // At t=0 of "zoom" (scale=1.6), effective strokeWidth = (outline_width * 2) / 1.6 = 20 / 1.6 = 12.5
    const sw = Number(pathEl.getAttribute("stroke-width"));
    expect(sw).toBeCloseTo(20 / 1.6, 2);
  });
});
