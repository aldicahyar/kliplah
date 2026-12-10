import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ClipPatch, ClipWithStyleOut } from "../api/clips";
import { LogoEditor } from "../components/LogoEditor";

function makeClip(logo: Record<string, unknown> | null = null): ClipWithStyleOut {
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
    layout_segments: [{ start: 0, end: 30, layout: "fit_blur", params: {} }],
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
    effective_style: {
      font_family: "Montserrat ExtraBold",
      logo,
    },
  };
}

describe("LogoEditor", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("upload then sets logo with defaults", async () => {
    const clip = makeClip(null);
    let sentPatch = null as ClipPatch | null;
    const enqueue = vi.fn(async (build: (latest: ClipWithStyleOut) => ClipPatch | null) => {
      sentPatch = build(clip);
      return clip;
    });
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(JSON.stringify({ id: "asset-1", type: "logo", url: "/api/assets/asset-1/file" }), {
        status: 201,
        headers: { "Content-Type": "application/json" },
      }),
    );

    render(<LogoEditor clip={clip} locked={false} enqueue={enqueue} />);
    const input = screen.getByLabelText("Pilih berkas") as HTMLInputElement;
    const file = new File(["png"], "logo.png", { type: "image/png" });
    fireEvent.change(input, { target: { files: [file] } });

    await waitFor(() => {
      expect(enqueue).toHaveBeenCalledTimes(1);
    });
    expect(sentPatch?.style_override?.logo).toEqual({
      enabled: true,
      asset_id: "asset-1",
      anchor: "top-right",
      size: 160,
      opacity: 0.9,
    });
  });

  it("upload error shown and style unchanged", async () => {
    const clip = makeClip(null);
    const enqueue = vi.fn();
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        JSON.stringify({ error: { code: "VALIDATION", message: "Ukuran file aset melebihi batas 5 MB." } }),
        { status: 422, headers: { "Content-Type": "application/json" } },
      ),
    );

    render(<LogoEditor clip={clip} locked={false} enqueue={enqueue} />);
    const input = screen.getByLabelText("Pilih berkas") as HTMLInputElement;
    const file = new File(["big"], "big.png", { type: "image/png" });
    fireEvent.change(input, { target: { files: [file] } });

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Ukuran file aset melebihi batas 5 MB.",
    );
    expect(enqueue).not.toHaveBeenCalled();
  });

  it("anchor change saves immediately", async () => {
    const user = userEvent.setup();
    const clip = makeClip({
      enabled: true,
      asset_id: "a1",
      anchor: "top-right",
      size: 160,
      opacity: 0.9,
    });
    let sentPatch = null as ClipPatch | null;
    const enqueue = vi.fn(async (build: (latest: ClipWithStyleOut) => ClipPatch | null) => {
      sentPatch = build(clip);
      return clip;
    });

    render(<LogoEditor clip={clip} locked={false} enqueue={enqueue} />);
    await user.click(screen.getByRole("button", { name: "Posisi logo" }));
    await user.click(screen.getByRole("option", { name: "Kiri bawah" }));
    expect(enqueue).toHaveBeenCalledTimes(1);
    expect(sentPatch?.style_override?.logo).toMatchObject({ anchor: "bottom-left" });
  });

  it("size and opacity debounced 400 ms", () => {
    vi.useFakeTimers();
    const clip = makeClip({
      enabled: true,
      asset_id: "a1",
      anchor: "top-right",
      size: 160,
      opacity: 0.9,
    });
    let sentPatch = null as ClipPatch | null;
    const enqueue = vi.fn(async (build: (latest: ClipWithStyleOut) => ClipPatch | null) => {
      sentPatch = build(clip);
      return clip;
    });
    const onDraftStyle = vi.fn();

    render(<LogoEditor clip={clip} locked={false} enqueue={enqueue} onDraftStyle={onDraftStyle} />);
    fireEvent.change(screen.getByLabelText("Ukuran logo (px)"), { target: { value: "200" } });
    fireEvent.change(screen.getByLabelText("Kepekatan logo"), { target: { value: "0.6" } });
    expect(enqueue).not.toHaveBeenCalled();
    expect(onDraftStyle).toHaveBeenCalled();

    act(() => {
      vi.advanceTimersByTime(400);
    });
    expect(enqueue).toHaveBeenCalledTimes(1);
    expect(sentPatch?.style_override?.logo).toMatchObject({ size: 200, opacity: 0.6 });
    vi.useRealTimers();
  });

  it("remove logo sends null", async () => {
    const user = userEvent.setup();
    const clip = makeClip({
      enabled: true,
      asset_id: "a1",
      anchor: "top-right",
      size: 160,
      opacity: 0.9,
    });
    let sentPatch = null as ClipPatch | null;
    const enqueue = vi.fn(async (build: (latest: ClipWithStyleOut) => ClipPatch | null) => {
      sentPatch = build(clip);
      return clip;
    });

    render(<LogoEditor clip={clip} locked={false} enqueue={enqueue} />);
    await user.click(screen.getByRole("button", { name: "Hapus logo" }));
    expect(enqueue).toHaveBeenCalledTimes(1);
    expect(sentPatch?.style_override?.logo).toBeNull();
  });

  it("project logo shown as initial value", () => {
    const clip = makeClip({
      enabled: true,
      asset_id: "proj-logo",
      anchor: "bottom-right",
      size: 140,
      opacity: 0.8,
    });
    render(<LogoEditor clip={clip} locked={false} enqueue={vi.fn()} />);
    expect(screen.getByLabelText("Ukuran logo (px)")).toHaveValue(140);
    expect(screen.getByRole("button", { name: "Posisi logo" })).toHaveTextContent("Kanan bawah");
  });

  it("locked disables all", () => {
    const clip = makeClip({
      enabled: true,
      asset_id: "a1",
      anchor: "top-right",
      size: 160,
      opacity: 0.9,
    });
    render(<LogoEditor clip={clip} locked={true} enqueue={vi.fn()} />);
    expect(screen.getByLabelText("Ganti berkas")).toBeDisabled();
    expect(screen.getByRole("button", { name: "Hapus logo" })).toBeDisabled();
    expect(screen.getByLabelText("Ukuran logo (px)")).toBeDisabled();
  });

  it("clamps logo size to >= 24 before sending", () => {
    vi.useFakeTimers();
    const clip = makeClip({
      enabled: true,
      asset_id: "a1",
      anchor: "top-right",
      size: 160,
      opacity: 0.9,
    });
    let sentPatch = null as ClipPatch | null;
    const enqueue = vi.fn(async (build: (latest: ClipWithStyleOut) => ClipPatch | null) => {
      sentPatch = build(clip);
      return clip;
    });
    render(<LogoEditor clip={clip} locked={false} enqueue={enqueue} />);
    fireEvent.change(screen.getByLabelText("Ukuran logo (px)"), { target: { value: "10" } });
    act(() => {
      vi.advanceTimersByTime(400);
    });
    expect(enqueue).toHaveBeenCalledTimes(1);
    expect(sentPatch?.style_override?.logo).toMatchObject({ size: 24 });
    vi.useRealTimers();
  });
});
