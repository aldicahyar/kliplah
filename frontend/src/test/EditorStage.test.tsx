import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { DocContext, EditDoc } from "../editor/doc";
import { EditorStage, SAFE_AREA } from "../editor/stage/EditorStage";
import type { UseClipPlaybackResult } from "../lib/useClipPlayback";

function makeDoc(overrides: Partial<EditDoc> = {}): EditDoc {
  return {
    pieces: [{ project_id: "proj-1", start: 0, end: 15 }],
    hook_text: "Judul hook aktif",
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
    videoAspect: 16 / 9,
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

  it("renders arrow/emoji placeholders and shows note only when present", () => {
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
          rotation: 0,
          emoji: "🔥",
          style: { size: 64 },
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

    expect(screen.getByText("Panah")).toBeInTheDocument();
    expect(screen.getByText("Emoji")).toBeInTheDocument();
    expect(screen.getByText("Panah dan emoji terlihat setelah render")).toBeInTheDocument();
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
    render(
      <EditorStage
        doc={makeDoc()}
        ctx={defaultCtx}
        playback={playback}
        selection={null}
        onSelect={vi.fn()}
        safeArea={false}
        onToggleSafeArea={vi.fn()}
      />,
    );

    expect(screen.getByText("00:02,50 / 00:15,00")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Ke awal" }));
    expect(playback.seek).toHaveBeenCalledWith(0);

    fireEvent.click(screen.getByRole("button", { name: "Mundur 1 bingkai" }));
    expect(playback.stepFrame).toHaveBeenCalledWith(-1);

    fireEvent.click(screen.getByRole("button", { name: "Putar" }));
    expect(playback.toggle).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "Maju 1 bingkai" }));
    expect(playback.stepFrame).toHaveBeenCalledWith(1);
  });

  it("renders safe area guide lines using SAFE_AREA constants when toggled on", () => {
    expect(SAFE_AREA).toEqual({ topPct: 8, bottomPct: 20, rightPct: 12 });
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
      expect(lblEl.style.padding).toBe("6px 10px");
      unmount();
    }
  });
});
