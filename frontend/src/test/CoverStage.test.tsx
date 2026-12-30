import { act, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CoverStage, type CoverStageProps } from "../editor/cover/CoverStage";
import type { CoverPreviewState } from "../editor/cover/useCoverPreview";
import { useCoverStage, type CoverStageArgs } from "../editor/cover/useCoverStage";
import { COVER, PIECES, PREVIEW, coverServer } from "./coverHelpers";

const READY: CoverPreviewState = { preview: PREVIEW, loading: false, error: null, retry: () => {} };
const picture = () => screen.getByRole("img", { name: "Pratinjau sampul" });
const busy = () => picture().closest("[aria-busy]")?.getAttribute("aria-busy");

describe("CoverStage", () => {
  const stage = (props: Partial<CoverStageProps> = {}) => (
    <CoverStage state={READY} needsFrame={false} view="cover" onView={() => {}} {...props} />
  );

  it("switches between the cover and the video", () => {
    const onView = vi.fn();
    const { rerender } = render(stage({ onView }));
    expect(screen.getByRole("button", { name: "Sampul" })).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(screen.getByRole("button", { name: "Video" }));
    expect(onView).toHaveBeenCalledWith("video");
    rerender(stage({ onView, view: "video" }));
    expect(screen.getByRole("button", { name: "Video" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.queryByRole("img")).toBeNull();
  });

  it("is busy until the picture itself has loaded", () => {
    const { rerender } = render(stage());
    expect(picture()).toHaveAttribute("src", PREVIEW.url);
    expect(busy()).toBe("true");
    fireEvent.load(picture());
    expect(busy()).toBe("false");
    rerender(stage({ state: { ...READY, loading: true } }));
    expect(busy()).toBe("true");
    rerender(stage({ state: { ...READY, preview: { ...PREVIEW, url: "/baru" } } }));
    expect(busy()).toBe("true");
    fireEvent.load(picture());
    expect(busy()).toBe("false");
  });

  it("says that the first picture is being made", () => {
    render(stage({ state: { ...READY, preview: null, loading: true } }));
    expect(screen.queryByRole("img")).toBeNull();
    expect(screen.getByRole("status")).toHaveTextContent("Menyusun sampul...");
  });

  it("shows an error with a way to try again", () => {
    const retry = vi.fn();
    render(stage({ state: { ...READY, error: "Sampul gagal disusun.", retry } }));
    expect(screen.getByRole("alert")).toHaveTextContent("Sampul gagal disusun.");
    fireEvent.click(screen.getByRole("button", { name: "Coba lagi" }));
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it("asks again for a picture that could not be loaded", () => {
    const retry = vi.fn();
    render(stage({ state: { ...READY, retry } }));
    const broken = picture();
    fireEvent.error(broken);
    expect(screen.getByRole("alert")).toHaveTextContent("Gambar sampul gagal dimuat.");
    fireEvent.click(screen.getByRole("button", { name: "Coba lagi" }));
    expect(retry).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(picture()).not.toBe(broken);
  });

  it("tells what to do when the moment was trimmed away", () => {
    render(stage({ needsFrame: true, state: { ...READY, preview: null } }));
    expect(screen.getByText("Momen sampul sudah terpangkas dari klip. Pilih frame lagi.")).toBeInTheDocument();
  });
});

describe("useCoverStage", () => {
  const pause = vi.fn();
  const flushNow = async () => true;
  const START = {
    open: true,
    clip: { id: "c1", updated_at: "t1", aspect: "9:16", effective_style: {}, layout_segments: [], pieces: [] } as CoverStageArgs["clip"],
    cover: COVER as typeof COVER | null, pieces: PIECES,
    sourceLabelText: "", playing: false, pause, flushNow,
  };
  const start = (changes: Partial<typeof START> = {}) =>
    renderHook((props: typeof START) => useCoverStage(props), { initialProps: { ...START, ...changes } });

  beforeEach(() => {
    pause.mockClear();
    vi.useFakeTimers();
    coverServer();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("covers the video only in the cover menu and only with a cover", () => {
    const { result, rerender } = start({ open: false });
    expect(result.current).toMatchObject({ covering: false, stage: null });
    rerender({ ...START, cover: null });
    expect(result.current).toMatchObject({ covering: false, stage: null });
    expect(pause).not.toHaveBeenCalled();
    rerender(START);
    expect(result.current.covering).toBe(true);
    expect(result.current.stage?.view).toBe("cover");
    expect(pause).toHaveBeenCalledTimes(1);
  });

  it("opening it over a playing video pauses that video and stays on the cover", () => {
    const { result, rerender } = start({ open: false, playing: true });
    rerender({ ...START, playing: true });
    expect(pause).toHaveBeenCalledTimes(1);
    rerender(START);
    expect(result.current.covering).toBe(true);
  });

  it("playing the video shows the video, and going back pauses it", () => {
    const { result, rerender } = start();
    pause.mockClear();
    rerender({ ...START, playing: true });
    expect(result.current).toMatchObject({ covering: false, stage: { view: "video" } });
    expect(pause).not.toHaveBeenCalled();
    act(() => result.current.stage?.onView("cover"));
    expect(result.current.covering).toBe(true);
    expect(pause).toHaveBeenCalledTimes(1);
  });

  it("choosing a frame, or opening the menu again, goes back to the cover", () => {
    const { result, rerender } = start();
    act(() => result.current.stage?.onView("video"));
    act(() => result.current.link.onShowCover());
    expect(result.current.covering).toBe(true);
    act(() => result.current.stage?.onView("video"));
    rerender({ ...START, open: false });
    expect(result.current.covering).toBe(false);
    rerender(START);
    expect(result.current.covering).toBe(true);
  });

  const settle = () => act(() => vi.advanceTimersByTimeAsync(400));
  const saved = (changes: object) => ({ ...START, clip: { ...START.clip, updated_at: "t2", ...changes } as CoverStageArgs["clip"] });

  it.each([
    ["style", saved({ effective_style: { logo: { asset_id: "l1" } } })],
    ["framing", saved({ layout_segments: [{ color: { preset: "hangat" } }] })],
    ["cuts", saved({ pieces: PIECES })],
    ["ratio", saved({ aspect: "1:1" })],
    ["source name", { ...START, sourceLabelText: "YT: Budi" }],
  ])("asks for a picture again after a new %s", async (_name, changed) => {
    const server = coverServer();
    const { rerender } = start();
    await settle();
    rerender(changed);
    await settle();
    expect(server.calls).toHaveLength(2);
  });

  it("saving the cover itself does not hold up the picture that is being made", async () => {
    const server = coverServer();
    const { rerender, result } = start();
    await act(() => vi.advanceTimersByTimeAsync(300));
    rerender(saved({ effective_style: {}, layout_segments: [], pieces: [] }));
    await act(() => vi.advanceTimersByTimeAsync(100));
    expect(server.calls).toHaveLength(1);
    expect(result.current.link.updatedAt).toBe("t2");
  });

  it("does not ask for a frame that is gone", async () => {
    const server = coverServer();
    const { result } = start({ pieces: [{ ...PIECES[0], start: 13 }] });
    await settle();
    expect(server.calls).toHaveLength(0);
    expect(result.current.stage?.needsFrame).toBe(true);
  });
});
