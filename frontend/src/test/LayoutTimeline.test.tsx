import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { ClipPatch, ClipWithStyleOut } from "../api/clips";
import { LayoutTimeline } from "../components/LayoutTimeline";

function makeClip(overrides: Partial<ClipWithStyleOut> = {}): ClipWithStyleOut {
  return {
    id: "clip-1",
    project_id: "proj-1",
    kind: "single",
    origin: "ai",
    rank: 1,
    score: 90,
    llm_score: 90,
    heatmap_bonus: 0,
    signal_bonus: 0,
    category: "edukasi",
    reason: "Bagus",
    pieces: [{ project_id: "proj-1", start: 0, end: 30 }],
    layout_segments: [
      { start: 0, end: 12, layout: "face_crop", params: { x: 0.5, zoom: 1 }, piece_index: 0, user_override: false },
      { start: 12, end: 30, layout: "fit_blur", params: { y: 0, scale: 1 }, piece_index: 0, user_override: false },
    ],
    style_override: {},
    style: null,
    overlays: [],
    hook_text: "Hook",
    hook_options: [],
    subtitles: [],
    captions: {},
    platform_uploads: {},
    status: "ready",
    needs_rerender: false,
    output_path: null,
    created_at: "2026-12-09T00:00:00Z",
    updated_at: "2026-12-09T00:00:00Z",
    materials_status: "idle",
    materials_stale: false,
    active_render_job: null,
    effective_style: {},
    ...overrides,
  };
}

function renderTimeline(
  clip: ClipWithStyleOut,
  opts: {
    locked?: boolean;
    playerTime?: number;
    hasFacecam?: boolean;
    enqueue?: ReturnType<typeof vi.fn>;
    seek?: ReturnType<typeof vi.fn>;
    onDraftLayout?: ReturnType<typeof vi.fn>;
    registerFlush?: ReturnType<typeof vi.fn>;
  } = {},
) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const enqueue = opts.enqueue ?? vi.fn(async (build: (latest: ClipWithStyleOut) => ClipPatch | null) => {
    build(clip);
    return clip;
  });
  const seek = opts.seek ?? vi.fn();

  const utils = render(
    <QueryClientProvider client={client}>
      <LayoutTimeline
        clip={clip}
        locked={opts.locked ?? false}
        enqueue={enqueue}
        playerTime={opts.playerTime ?? 5}
        seek={seek}
        hasFacecam={opts.hasFacecam ?? false}
        onDraftLayout={opts.onDraftLayout}
        registerFlush={opts.registerFlush}
      />
    </QueryClientProvider>,
  );
  return { ...utils, enqueue, seek };
}

describe("LayoutTimeline", () => {
  it("click block selects part and seeks", async () => {
    const user = userEvent.setup();
    const { seek } = renderTimeline(makeClip());
    const blocks = screen.getAllByRole("button", { name: /Bagian \d+:/ });
    expect(blocks).toHaveLength(2);
    await user.click(blocks[1]);
    expect(seek).toHaveBeenCalledWith(12);
    expect(screen.getByText(/Bagian 2 dari 2/)).toBeInTheDocument();
  });

  it("split at playhead sends two segments with user_override", async () => {
    const user = userEvent.setup();
    const clip = makeClip({
      layout_segments: [
        { start: 0, end: 30, layout: "face_crop", params: { x: 0.5, zoom: 1 }, piece_index: 0, user_override: false },
      ],
    });
    let sentPatch = null as ClipPatch | null;
    const enqueue = vi.fn(async (build: (latest: ClipWithStyleOut) => ClipPatch | null) => {
      sentPatch = build(clip);
      return clip;
    });
    renderTimeline(clip, { playerTime: 8, enqueue });
    await user.click(screen.getByRole("button", { name: "Potong di sini" }));
    expect(enqueue).toHaveBeenCalledTimes(1);
    expect(sentPatch?.layout_segments).toHaveLength(2);
    expect(sentPatch?.layout_segments?.[0]).toMatchObject({ start: 0, end: 8, user_override: true });
    expect(sentPatch?.layout_segments?.[1]).toMatchObject({ start: 8, end: 30, user_override: true });
  });

  it("split disabled near edge", () => {
    const clip = makeClip({
      layout_segments: [
        { start: 0, end: 30, layout: "face_crop", params: { x: 0.5, zoom: 1 }, piece_index: 0, user_override: false },
      ],
    });
    renderTimeline(clip, { playerTime: 0.3 });
    expect(screen.getByRole("button", { name: "Potong di sini" })).toBeDisabled();
  });

  it("merge with next", async () => {
    const user = userEvent.setup();
    const clip = makeClip();
    let sentPatch = null as ClipPatch | null;
    const enqueue = vi.fn(async (build: (latest: ClipWithStyleOut) => ClipPatch | null) => {
      sentPatch = build(clip);
      return clip;
    });
    renderTimeline(clip, { enqueue });
    await user.click(screen.getByRole("button", { name: "Gabung dengan berikutnya" }));
    expect(sentPatch?.layout_segments).toHaveLength(1);
    expect(sentPatch?.layout_segments?.[0]).toMatchObject({
      start: 0,
      end: 30,
      layout: "face_crop",
      user_override: true,
    });
  });

  it("boundary nudge 0.5 s", async () => {
    const user = userEvent.setup();
    const clip = makeClip();
    let sentPatch = null as ClipPatch | null;
    const enqueue = vi.fn(async (build: (latest: ClipWithStyleOut) => ClipPatch | null) => {
      sentPatch = build(clip);
      return clip;
    });
    renderTimeline(clip, { enqueue });
    await user.click(screen.getByRole("button", { name: "Geser batas maju 0,5 detik" }));
    expect(sentPatch?.layout_segments?.[0]).toMatchObject({ end: 12.5, user_override: true });
    expect(sentPatch?.layout_segments?.[1]).toMatchObject({ start: 12.5, user_override: true });
  });

  it("layout dropdown hides facecam layouts without facecam_box", async () => {
    const user = userEvent.setup();
    renderTimeline(makeClip(), { hasFacecam: false });
    const trigger = screen.getByRole("button", { name: "Tata letak bagian" });
    await user.click(trigger);
    expect(screen.getByRole("option", { name: /^Wajah/ })).toBeInTheDocument();
    expect(screen.getByRole("option", { name: "Penuh (latar blur)" })).toBeInTheDocument();
    expect(screen.queryByRole("option", { name: "Facecam + permainan" })).not.toBeInTheDocument();
  });

  it("stack part shows label and can be changed but not created", async () => {
    const user = userEvent.setup();
    const clip = makeClip({
      layout_segments: [
        { start: 0, end: 30, layout: "stack", params: {}, piece_index: 0, user_override: true },
      ],
    });
    let sentPatch = null as ClipPatch | null;
    const enqueue = vi.fn(async (build: (latest: ClipWithStyleOut) => ClipPatch | null) => {
      sentPatch = build(clip);
      return clip;
    });
    renderTimeline(clip, { enqueue });
    const trigger = screen.getByRole("button", { name: "Tata letak bagian" });
    expect(trigger).toHaveTextContent(/Tumpuk dua sumber \(tidak bisa disunting di sini\)/);
    await user.click(trigger);
    expect(screen.getByRole("option", { name: /Tumpuk dua sumber/ })).toBeDisabled();
    await user.click(screen.getByRole("option", { name: "Penuh (latar blur)" }));
    expect(sentPatch?.layout_segments?.[0]).toMatchObject({ layout: "fit_blur", user_override: true });
  });

  it("facecam segment without facecam_box shows its layout name in dropdown and disables it", async () => {
    const user = userEvent.setup();
    const clip = makeClip({
      layout_segments: [
        { start: 0, end: 30, layout: "facecam_gameplay", params: { split: 0.34, game_x: 0.5 }, piece_index: 0, user_override: true },
      ],
    });
    renderTimeline(clip, { hasFacecam: false });
    const trigger = screen.getByRole("button", { name: "Tata letak bagian" });
    expect(trigger).toHaveTextContent("Facecam + permainan");
    await user.click(trigger);
    expect(screen.getByRole("option", { name: /^Facecam \+ permainan/ })).toBeDisabled();
    expect(screen.getByRole("option", { name: "Wajah" })).toBeEnabled();
  });

  it("flush ignores params unknown to the latest segment layout", () => {
    vi.useFakeTimers();
    const clip = makeClip();
    let builtPatch: ClipPatch | null | undefined;
    const enqueue = vi.fn(async (build: (latest: ClipWithStyleOut) => ClipPatch | null) => {
      const latest = makeClip({
        layout_segments: [
          { start: 0, end: 12, layout: "fit_blur", params: { y: 0, scale: 1 }, piece_index: 0, user_override: true },
          { start: 12, end: 30, layout: "fit_blur", params: { y: 0, scale: 1 }, piece_index: 0, user_override: false },
        ],
      });
      builtPatch = build(latest);
      return latest;
    });
    renderTimeline(clip, { enqueue });
    fireEvent.change(screen.getByLabelText("Perbesaran"), { target: { value: "1.8" } });
    act(() => {
      vi.advanceTimersByTime(400);
    });
    expect(enqueue).toHaveBeenCalledTimes(1);
    expect(builtPatch).toBeNull();
    vi.useRealTimers();
  });

  it("slider debounced 400 ms", () => {
    vi.useFakeTimers();
    const clip = makeClip();
    let sentPatch = null as ClipPatch | null;
    const enqueue = vi.fn(async (build: (latest: ClipWithStyleOut) => ClipPatch | null) => {
      sentPatch = build(clip);
      return clip;
    });
    const onDraftLayout = vi.fn();
    renderTimeline(clip, { enqueue, onDraftLayout });
    const slider = screen.getByLabelText("Perbesaran");
    fireEvent.change(slider, { target: { value: "1.8" } });
    expect(enqueue).not.toHaveBeenCalled();
    expect(onDraftLayout).toHaveBeenCalled();

    act(() => {
      vi.advanceTimersByTime(400);
    });
    expect(enqueue).toHaveBeenCalledTimes(1);
    expect(sentPatch?.layout_segments?.[0]).toMatchObject({
      params: { x: 0.5, zoom: 1.8 },
      user_override: true,
    });
    vi.useRealTimers();
  });

  it("locked disables all", () => {
    renderTimeline(makeClip(), { locked: true });
    expect(screen.getByRole("button", { name: "Potong di sini" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Gabung dengan berikutnya" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Tata letak bagian" })).toBeDisabled();
    expect(screen.getByLabelText("Perbesaran")).toBeDisabled();
  });
});
