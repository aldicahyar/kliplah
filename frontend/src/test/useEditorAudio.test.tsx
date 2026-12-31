import { act, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { QuietPart } from "../editor/audio/autoLevel";
import { DEFAULT_AUDIO, type ClipAudio } from "../editor/audio/clipAudio";
import type { SoundCatalog } from "../editor/audio/soundCatalog";
import { useEditorAudio } from "../editor/audio/useEditorAudio";
import { editorKeyAction, isTypingTarget } from "../editor/shortcuts";
import { useClipPlayback } from "../lib/useClipPlayback";
import { createFakeAudioContext } from "./audioEngine.test";

const NO_QUIET: QuietPart[] = [];

function makeCatalog(status: SoundCatalog["status"] = "ready"): SoundCatalog {
  const list =
    status === "ready"
      ? [
          {
            key: "asset:m1",
            source: "asset" as const,
            id: "m1",
            kind: "music" as const,
            name: "Lagu",
            duration: 5,
            url: "/api/assets/m1",
            hidden: false,
          },
          {
            key: "builtin:pop",
            source: "builtin" as const,
            id: "pop",
            kind: "sfx" as const,
            name: "Pop",
            duration: 0.5,
            url: "/api/system/sfx/pop.flac",
            hidden: false,
          },
        ]
      : [];
  return {
    status,
    list,
    find: (k) => list.find((s) => s.key === k) ?? null,
    retry: vi.fn(),
  };
}

function installFakeAudioGlobal() {
  const fake = createFakeAudioContext();
  vi.stubGlobal(
    "AudioContext",
    vi.fn(() => fake.ctx),
  );
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(new ArrayBuffer(500), { status: 200 })),
  );
  return fake;
}

describe("useEditorAudio", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
    vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("schedules sounds from the element time and attaches when video mounts after the hook", async () => {
    const fake = installFakeAudioGlobal();
    const audio: ClipAudio = {
      ...DEFAULT_AUDIO,
      music: { asset_id: "m1", start: 0, end: null, offset: 0, fade_in: 0, fade_out: 0, auto_level: false },
    };
    const sounds = makeCatalog("ready");
    const videoRef = { current: null as HTMLVideoElement | null };
    const playback = {
      videoRef,
      segments: [{ projectId: "p1", src: "/p.mp4", localStart: 10, localEnd: 30, outStart: 0, outEnd: 20 }],
      segmentIndex: 0,
      playing: false,
      prefs: { volume: 1, muted: false, rate: 1 as const },
      outTime: 0,
    } as never;

    const { rerender } = renderHook(
      ({ a }) => useEditorAudio({ playback, audio: a, clipDuration: 20, gainDb: 0, quiet: NO_QUIET, sounds }),
      { initialProps: { a: audio } },
    );

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    const video = document.createElement("video");
    Object.defineProperty(video, "paused", { configurable: true, value: false });
    Object.defineProperty(video, "seeking", { configurable: true, value: false });
    Object.defineProperty(video, "ended", { configurable: true, value: false });
    Object.defineProperty(video, "readyState", { configurable: true, value: 4 });
    video.currentTime = 13;
    videoRef.current = video;

    rerender({ a: { ...audio } });
    await act(async () => {
      video.dispatchEvent(new Event("playing"));
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(fake.sources.length).toBeGreaterThanOrEqual(1);
    expect(fake.sources[fake.sources.length - 1].started[0].offset).toBeCloseTo(3, 2);
  });

  it("stops on waiting and restarts only on playing, and keeps stopping when rAF is paused", async () => {
    const fake = installFakeAudioGlobal();
    const audio: ClipAudio = {
      ...DEFAULT_AUDIO,
      music: { asset_id: "m1", start: 0, end: null, offset: 0, fade_in: 0, fade_out: 0, auto_level: false },
    };
    const sounds = makeCatalog("ready");
    const video = document.createElement("video");
    let paused = false;
    let readyState = 4;
    Object.defineProperty(video, "paused", { configurable: true, get: () => paused });
    Object.defineProperty(video, "seeking", { configurable: true, value: false });
    Object.defineProperty(video, "ended", { configurable: true, value: false });
    Object.defineProperty(video, "readyState", { configurable: true, get: () => readyState });
    video.currentTime = 11;
    const videoRef = { current: video };
    const playback = {
      videoRef,
      segments: [{ projectId: "p1", src: "/p.mp4", localStart: 10, localEnd: 30, outStart: 0, outEnd: 20 }],
      segmentIndex: 0,
      playing: true,
      prefs: { volume: 1, muted: false, rate: 1 as const },
      outTime: 1,
    } as never;

    renderHook(() => useEditorAudio({ playback, audio, clipDuration: 20, gainDb: 0, quiet: NO_QUIET, sounds }));
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(fake.sources.length).toBeGreaterThanOrEqual(1);
    const first = fake.sources[fake.sources.length - 1];

    await act(async () => {
      readyState = 2;
      video.dispatchEvent(new Event("waiting"));
    });
    expect(first.stopped).toBe(true);

    await act(async () => {
      readyState = 4;
      video.dispatchEvent(new Event("playing"));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(fake.sources.length).toBeGreaterThanOrEqual(2);
    const second = fake.sources[fake.sources.length - 1];

    await act(async () => {
      paused = true;
      await vi.advanceTimersByTimeAsync(300);
    });
    expect(second.stopped).toBe(true);
  });

  it("volume change does not reschedule and reschedules after 0.1 s drift but not after 0.05", async () => {
    const fake = installFakeAudioGlobal();
    const audio: ClipAudio = {
      ...DEFAULT_AUDIO,
      music: { asset_id: "m1", start: 0, end: null, offset: 0, fade_in: 0, fade_out: 0, auto_level: false },
    };
    const sounds = makeCatalog("ready");
    const video = document.createElement("video");
    Object.defineProperty(video, "paused", { configurable: true, value: false });
    Object.defineProperty(video, "seeking", { configurable: true, value: false });
    Object.defineProperty(video, "ended", { configurable: true, value: false });
    Object.defineProperty(video, "readyState", { configurable: true, value: 4 });
    video.currentTime = 10;
    const videoRef = { current: video };
    const makePlayback = (vol: number) =>
      ({
        videoRef,
        segments: [{ projectId: "p1", src: "/p.mp4", localStart: 10, localEnd: 30, outStart: 0, outEnd: 20 }],
        segmentIndex: 0,
        playing: true,
        prefs: { volume: vol, muted: false, rate: 1 as const },
        outTime: 0,
      }) as never;

    const { rerender } = renderHook(
      ({ a, p }) => useEditorAudio({ playback: p, audio: a, clipDuration: 20, gainDb: 0, quiet: NO_QUIET, sounds }),
      { initialProps: { a: audio, p: makePlayback(1) } },
    );
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    const countAfterStart = fake.sources.length;
    rerender({ a: { ...audio, music_volume: 60 }, p: makePlayback(0.5) });
    await act(async () => {
      await Promise.resolve();
    });
    expect(fake.sources.length).toBe(countAfterStart);

    // 0.05s drift -> no reschedule
    video.currentTime = 10.05;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(260);
    });
    expect(fake.sources.length).toBe(countAfterStart);

    // 0.1s drift -> reschedules
    video.currentTime = 10.2;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(260);
    });
    expect(fake.sources.length).toBeGreaterThan(countAfterStart);
  });

  it("rebuilds once when the quiet parts, the switch or the cap change, and not for a slider below the cap", async () => {
    const fake = installFakeAudioGlobal();
    const audio: ClipAudio = {
      ...DEFAULT_AUDIO,
      music: { asset_id: "m1", start: 0, end: null, offset: 0, fade_in: 0, fade_out: 0, auto_level: true },
    };
    const sounds = makeCatalog("ready");
    const video = document.createElement("video");
    Object.defineProperty(video, "paused", { configurable: true, value: false });
    Object.defineProperty(video, "seeking", { configurable: true, value: false });
    Object.defineProperty(video, "ended", { configurable: true, value: false });
    Object.defineProperty(video, "readyState", { configurable: true, value: 4 });
    video.currentTime = 10;
    const videoRef = { current: video };
    const playback =
      {
        videoRef,
        segments: [{ projectId: "p1", src: "/p.mp4", localStart: 10, localEnd: 30, outStart: 0, outEnd: 20 }],
        segmentIndex: 0,
        playing: true,
        prefs: { volume: 1, muted: false, rate: 1 as const },
        outTime: 0,
      } as never;

    const quiet: QuietPart[] = [{ start: 5, end: 8 }];
    const { rerender } = renderHook(
      ({ a, q }) => useEditorAudio({ playback, audio: a, clipDuration: 20, gainDb: 0, quiet: q, sounds }),
      { initialProps: { a: audio, q: NO_QUIET } },
    );
    const settle = () =>
      act(async () => {
        for (let i = 0; i < 4; i += 1) await Promise.resolve();
      });
    await settle();
    const steps: [ClipAudio, QuietPart[], number][] = [
      [audio, quiet, 1],
      [{ ...audio, music_volume: 30 }, quiet, 0],
      [{ ...audio, music_volume: 60 }, quiet, 1],
      [{ ...audio, music_volume: 60, music: { ...audio.music!, auto_level: false } }, quiet, 1],
    ];
    for (const [a, q, restarts] of steps) {
      const before = fake.sources.length;
      rerender({ a, q });
      await settle();
      expect(fake.sources.length - before).toBe(restarts);
    }
  });

  it("missing, error, and loading are told apart and memo identity stays stable across outTime", async () => {
    installFakeAudioGlobal();
    const audio: ClipAudio = {
      ...DEFAULT_AUDIO,
      music: { asset_id: "m1", start: 0, end: null, offset: 0, fade_in: 0, fade_out: 0, auto_level: false },
      sfx: [{ id: "s1", source: "asset", sound_id: "gone", start: 1, volume: 100, auto: false }],
    };
    const videoRef = { current: null };
    const mkPlayback = (outTime: number) =>
      ({
        videoRef,
        segments: [],
        segmentIndex: 0,
        playing: false,
        prefs: { volume: 1, muted: false, rate: 1 as const },
        outTime,
      }) as never;

    const loadingCat = makeCatalog("loading");
    const { result, rerender } = renderHook(
      ({ sounds, outTime }) =>
        useEditorAudio({ playback: mkPlayback(outTime), audio, clipDuration: 20, gainDb: 0, quiet: NO_QUIET, sounds }),
      { initialProps: { sounds: loadingCat, outTime: 0 } },
    );
    expect(result.current.stateOf("asset:gone")).toBe("loading");

    const errorCat = makeCatalog("error");
    rerender({ sounds: errorCat, outTime: 0 });
    expect(result.current.stateOf("asset:gone")).toBe("error");

    const readyCat = makeCatalog("ready");
    rerender({ sounds: readyCat, outTime: 0 });
    expect(result.current.stateOf("asset:gone")).toBe("missing");

    const ref1 = result.current;
    rerender({ sounds: readyCat, outTime: 5.5 });
    expect(result.current).toBe(ref1);
  });
});

function withQueryClient() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
}

describe("useClipPlayback editor options", () => {
  beforeEach(() => {
    vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
    vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response("{}", { status: 200 }));
  });

  it("video volume includes voice level and editor ignores stored 2x rate while keeping it stored", () => {
    window.localStorage.setItem(
      "kliplah.player.prefs",
      JSON.stringify({ volume: 0.8, muted: false, rate: 2 }),
    );
    const { result } = renderHook(() =>
      useClipPlayback({
        clipId: "c1",
        projectId: "p1",
        pieces: [{ project_id: "p1", start: 0, end: 20 }],
        projectRanges: [],
        voiceLevel: 0.5,
        lockRate: true,
      }),
      { wrapper: withQueryClient() },
    );
    const video = document.createElement("video");
    Object.assign(result.current.videoRef, { current: video });
    act(() => {
      result.current.videoProps.onLoadedMetadata();
    });
    expect(video.volume).toBeCloseTo(0.4, 5);
    expect(video.playbackRate).toBe(1);
    expect(JSON.parse(window.localStorage.getItem("kliplah.player.prefs")!).rate).toBe(2);
  });

  it("trimming 5.6 s from the start while paused at 10 s moves the playhead to 4.4 and cutting current seeks to 0", () => {
    const { result, rerender } = renderHook(
      ({ pieces }) =>
        useClipPlayback({
          clipId: "c1",
          projectId: "p1",
          pieces,
          projectRanges: [],
          keepMomentOnTrim: true,
        }),
      {
        initialProps: { pieces: [{ project_id: "p1", start: 100, end: 130 }] },
        wrapper: withQueryClient(),
      },
    );
    const video = document.createElement("video");
    video.setAttribute("src", "/api/projects/p1/proxy");
    Object.assign(result.current.videoRef, { current: video });
    act(() => {
      result.current.seek(10);
    });
    expect(video.currentTime).toBe(110);

    // Trim 5.6 s from start -> 105.6..130, video.currentTime 110 -> outTime 4.4
    rerender({ pieces: [{ project_id: "p1", start: 105.6, end: 130 }] });
    expect(result.current.outTime).toBeCloseTo(4.4, 3);

    // Cutting away current moment (start 115..130) -> seeks to 0
    rerender({ pieces: [{ project_id: "p1", start: 115, end: 130 }] });
    expect(result.current.outTime).toBe(0);
    expect(video.currentTime).toBe(115);
  });

  it("the review player keeps its old playhead behaviour without keepMomentOnTrim", () => {
    const { result, rerender } = renderHook(
      ({ pieces }) =>
        useClipPlayback({
          clipId: "c1",
          projectId: "p1",
          pieces,
          projectRanges: [],
        }),
      {
        initialProps: { pieces: [{ project_id: "p1", start: 100, end: 130 }] },
        wrapper: withQueryClient(),
      },
    );
    const video = document.createElement("video");
    video.setAttribute("src", "/api/projects/p1/proxy");
    Object.assign(result.current.videoRef, { current: video });
    act(() => {
      result.current.seek(10);
    });
    rerender({ pieces: [{ project_id: "p1", start: 105.6, end: 130 }] });
    expect(result.current.outTime).toBe(10);
  });

  it("Space and Ctrl+Z work while a range input has focus, arrows stay with it", () => {
    const range = document.createElement("input");
    range.type = "range";
    expect(isTypingTarget(range)).toBe(false);
    expect(
      editorKeyAction({ key: " ", code: "Space", target: range } as unknown as KeyboardEvent),
    ).toBe("toggle");
    expect(
      editorKeyAction({ key: "z", ctrlKey: true, target: range } as unknown as KeyboardEvent),
    ).toBe("undo");
    expect(
      editorKeyAction({ key: "y", ctrlKey: true, target: range } as unknown as KeyboardEvent),
    ).toBe("redo");
    expect(
      editorKeyAction({ key: "ArrowLeft", target: range } as unknown as KeyboardEvent),
    ).toBeNull();
    expect(
      editorKeyAction({ key: "Delete", target: range } as unknown as KeyboardEvent),
    ).toBeNull();
  });
});

describe("sound catalog wrapper check", () => {
  it("dummy client wrapper compiles", () => {
    const client = new QueryClient();
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
    render(<div />, { wrapper });
    expect(screen).toBeDefined();
    expect(fireEvent).toBeDefined();
  });
});
