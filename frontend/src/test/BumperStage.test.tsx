import { act, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_PLAYER_PREFS } from "../lib/playerPrefs";
import { BumperStage, type BumperStageProps } from "../editor/bumper/BumperStage";
import { BumperSummary } from "../editor/bumper/BumperSummary";
import { useBumperStage, type BumperStageArgs } from "../editor/bumper/useBumperStage";
import { CARD, PIECES, PREVIEW, TEASER, VIDEO } from "./bumperHelpers";
import { jsonResponse } from "./coverHelpers";

const READY = { preview: PREVIEW, loading: false, error: null, retry: () => {} };
const player = () => screen.getByLabelText<HTMLVideoElement>("Pratinjau bumper");
let pause: ReturnType<typeof vi.spyOn>;
let play: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  pause = vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  play = vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("BumperStage", () => {
  const stage = (props: Partial<BumperStageProps> = {}) => (
    <BumperStage state={READY} view="cover" onView={() => {}} prefs={DEFAULT_PLAYER_PREFS} quiet={false} onPlay={() => {}} {...props} />
  );

  it("switches between the bumper and the video", () => {
    const onView = vi.fn();
    const { rerender } = render(stage({ onView }));
    expect(screen.getByRole("button", { name: "Bumper" })).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(screen.getByRole("button", { name: "Video" }));
    expect(onView).toHaveBeenCalledWith("video");
    rerender(stage({ onView, view: "video" }));
    expect(screen.queryByLabelText("Pratinjau bumper")).toBeNull();
  });

  it("plays each new result from its start, with a way to pause it", () => {
    const { rerender } = render(stage());
    const first = player();
    expect(first).toHaveAttribute("src", PREVIEW.url);
    expect(play).toHaveBeenCalledTimes(1);
    expect(first.controls).toBe(true);
    rerender(stage({ state: { ...READY, preview: { ...PREVIEW, url: "/baru" } } }));
    expect(player()).not.toBe(first);
    expect(play).toHaveBeenCalledTimes(2);
    expect(player()).toHaveAttribute("src", "/baru");
  });

  it("rests on the middle once it is over, because it may end in black", () => {
    render(stage());
    Object.defineProperty(player(), "duration", { value: 3 });
    fireEvent.ended(player());
    expect(player().currentTime).toBe(1.5);
    fireEvent.play(player());
    expect(player().currentTime).toBe(0);
    player().currentTime = 1;
    fireEvent.play(player());
    expect(player().currentTime).toBe(1);
  });

  it("plays on from where the user went after it was over", () => {
    render(stage());
    Object.defineProperty(player(), "duration", { value: 3 });
    fireEvent.ended(player());
    player().currentTime = 2.2;
    fireEvent.play(player());
    expect(player().currentTime).toBe(2.2);
  });

  it("does not talk over a sound that is being tried, and stops it once the user plays the bumper", () => {
    const onPlay = vi.fn();
    render(stage({ quiet: true, onPlay }));
    expect(play).not.toHaveBeenCalled();
    fireEvent.play(player());
    expect(onPlay).toHaveBeenCalledTimes(1);
  });

  it("keeps the keys of its controls away from the clip, but not Undo", () => {
    render(stage());
    const heard = vi.fn();
    window.addEventListener("keydown", heard);
    for (const key of [" ", "ArrowLeft", "ArrowRight"]) fireEvent.keyDown(player(), { key });
    expect(heard).not.toHaveBeenCalled();
    fireEvent.keyDown(player(), { key: "z", ctrlKey: true });
    expect(heard).toHaveBeenCalledTimes(1);
    window.removeEventListener("keydown", heard);
  });

  it("follows the volume of the player", () => {
    const { rerender } = render(stage({ prefs: { ...DEFAULT_PLAYER_PREFS, volume: 0.3, muted: false } }));
    expect(player().volume).toBeCloseTo(0.3);
    rerender(stage({ prefs: { ...DEFAULT_PLAYER_PREFS, volume: 0.3, muted: true } }));
    expect(player().muted).toBe(true);
  });

  it("stops when it goes away or when a sound is being tried", () => {
    const { rerender, unmount } = render(stage());
    pause.mockClear();
    rerender(stage({ quiet: true }));
    expect(pause).toHaveBeenCalledTimes(1);
    unmount();
    expect(pause).toHaveBeenCalledTimes(2);
  });

  it("does not play by itself for who asked for less motion", () => {
    vi.stubGlobal("matchMedia", (media: string) => ({ media, matches: true, addEventListener: () => {}, removeEventListener: () => {} }));
    render(stage());
    expect(play).not.toHaveBeenCalled();
    Object.defineProperty(player(), "duration", { value: 3 });
    fireEvent.loadedMetadata(player());
    expect(player().currentTime).toBe(1.5); // an outro starts black
  });

  it("keeps the old one in sight while the new one is made", () => {
    const { rerender } = render(stage({ state: { ...READY, loading: true } }));
    expect(player()).toHaveAttribute("src", PREVIEW.url);
    expect(screen.getByRole("status")).toHaveTextContent("Menyusun bumper...");
    rerender(stage());
    expect(screen.getByRole("status")).toHaveTextContent("");
  });

  it("shows an error with a way to try again", () => {
    const retry = vi.fn();
    render(stage({ state: { ...READY, error: "Tidak ada orang.", retry } }));
    expect(screen.getByRole("alert")).toHaveTextContent("Tidak ada orang.");
    fireEvent.click(screen.getByRole("button", { name: "Coba lagi" }));
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it("asks again for a video that could not be loaded", () => {
    const retry = vi.fn();
    render(stage({ state: { ...READY, retry } }));
    fireEvent.error(player());
    expect(screen.getByRole("alert")).toHaveTextContent("Video bumper gagal dimuat.");
    fireEvent.click(screen.getByRole("button", { name: "Coba lagi" }));
    expect(retry).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

describe("useBumperStage", () => {
  const LOOK = { aspect: "9:16", effective_style: {}, layout_segments: [], pieces: PIECES, hook_text: "", subtitles: [], cover: null };
  const CLIP = { ...LOOK, id: "c1", updated_at: "t1", source_label_on: true };
  const ARGS: BumperStageArgs = {
    open: true, clip: CLIP, bumpers: { intro: CARD, outro: null }, sourceLabelText: "YT: Budi", prefs: DEFAULT_PLAYER_PREFS, auditioning: false, stopAudition: () => {},
    playing: false, pause: vi.fn(), seek: vi.fn(), flushNow: async () => true,
  };
  let paths: string[];
  const start = (changes: Partial<BumperStageArgs> = {}) =>
    renderHook((props: BumperStageArgs) => useBumperStage(props), { initialProps: { ...ARGS, ...changes } });
  const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

  beforeEach(() => {
    vi.useFakeTimers();
    paths = [];
    vi.stubGlobal("fetch", async (path: string) => {
      paths.push(path);
      return jsonResponse(PREVIEW);
    });
  });

  it("covers the video with the bumper of the chosen place", async () => {
    const { result } = start({ bumpers: { intro: CARD, outro: VIDEO } });
    await wait(700);
    expect(result.current).toMatchObject({ covering: true, stage: { view: "cover", state: { preview: PREVIEW } } });
    act(() => result.current.link.onPosition("outro"));
    await wait(700);
    expect(paths).toEqual(["/api/clips/c1/bumpers/intro/preview", "/api/clips/c1/bumpers/outro/preview"]);
  });

  it("leaves the video alone for a teaser, without bumpers and in other menus", async () => {
    for (const changes of [{ bumpers: { intro: TEASER, outro: null } }, { bumpers: null }, { open: false }]) {
      const { result, unmount } = start(changes);
      await wait(700);
      expect(result.current).toMatchObject({ covering: false, stage: null });
      unmount();
    }
    expect(paths).toEqual([]);
  });

  it("gives way when the clip is played", () => {
    const { result, rerender } = start();
    rerender({ ...ARGS, playing: true });
    expect(result.current).toMatchObject({ covering: false, stage: { view: "video" } });
  });

  it("asks again when the label changed, but not for a save of the bumpers", async () => {
    const { rerender } = start();
    await wait(700);
    rerender({ ...ARGS, clip: { ...CLIP, updated_at: "t2" } });
    await wait(700);
    expect(paths).toHaveLength(1);
    rerender({ ...ARGS, clip: { ...CLIP, effective_style: { source_label: { size: 40 } } } });
    await wait(700);
    expect(paths).toHaveLength(2);
  });

  it("samples are asked for again when the clip changed, not when only its bumpers did", () => {
    const { result, rerender } = start();
    const before = result.current.link.sampleRevision;
    rerender({ ...ARGS, clip: { ...CLIP, updated_at: "t2" } });
    expect(result.current.link.sampleRevision).toBe(before);
    rerender({ ...ARGS, clip: { ...CLIP, updated_at: "t3", hook_text: "Lain" } });
    expect(result.current.link.sampleRevision).not.toBe(before);
  });
});

describe("BumperSummary", () => {
  it("is only there with bumpers", () => {
    const { container, rerender } = render(<BumperSummary clipS={45.3} bumpers={null} />);
    expect(container).toBeEmptyDOMElement();
    rerender(<BumperSummary clipS={45.3} bumpers={{ intro: CARD, outro: null }} />);
    expect(container).toHaveTextContent("Intro 2,0 dtk + klip 45,3 dtk = 47,3 dtk");
    expect(container).not.toHaveTextContent("60 detik");
    rerender(<BumperSummary clipS={59} bumpers={{ intro: CARD, outro: null }} />);
    expect(container).toHaveTextContent("Total lebih dari 60 detik karena bumper.");
  });
});
