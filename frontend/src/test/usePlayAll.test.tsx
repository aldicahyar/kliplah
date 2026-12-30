import { act, renderHook } from "@testing-library/react";
import { useCallback, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Bumpers } from "../editor/bumper/bumperDoc";
import { usePlayAll, type PlayAllArgs } from "../editor/bumper/usePlayAll";
import { DEFAULT_PLAYER_PREFS } from "../lib/playerPrefs";
import { CARD, PIECES, PREVIEW, TEASER } from "./bumperHelpers";
import { errorResponse, jsonResponse } from "./coverHelpers";

type Reply = Response | Promise<Response>;
type Changes = Partial<Omit<PlayAllArgs, "playback">>;

const BOTH: Bumpers = { intro: CARD, outro: { ...CARD, preset: "part_dua" } };
const CLIP_S = 30;
let asked: string[];
let reply: (path: string) => Reply;
let flushNow: ReturnType<typeof vi.fn<() => Promise<boolean>>>;
let onStart: ReturnType<typeof vi.fn>;
let log: string[];

beforeEach(() => {
  asked = [];
  log = [];
  reply = (path) => jsonResponse({ ...PREVIEW, url: path.includes("/intro/") ? "/intro.mp4" : "/outro.mp4" });
  flushNow = vi.fn(async () => true);
  onStart = vi.fn();
  vi.stubGlobal("fetch", async (path: string) => {
    asked.push(path);
    return reply(path);
  });
});

afterEach(() => vi.unstubAllGlobals());

/** A player that keeps the rules of useClipPlayback, without a video. */
function useFakePlayer(startLooping: boolean) {
  const [state, setState] = useState({ playing: false, isEnded: false, outTime: 0 });
  const [looping, setLooping] = useState(startLooping);
  const seek = useCallback((at: number, autoPlay = false) => {
    log.push(`seek ${at}${autoPlay ? " play" : ""}`);
    setState((was) => ({ playing: autoPlay || was.playing, isEnded: false, outTime: at }));
  }, []);
  const pause = useCallback(() => {
    log.push("pause");
    setState((was) => ({ ...was, playing: false }));
  }, []);
  return { ...state, setState, looping, setLooping, seek, pause, prefs: DEFAULT_PLAYER_PREFS };
}

function open(changes: Changes = {}, looping = false) {
  const base = {
    clipId: "c1", bumpers: BOTH, pieces: PIECES, docRevision: "1", category: "bumper", locked: false,
    interrupted: false, flushNow, onStart,
  };
  const view = renderHook(
    (props: Changes) => {
      const player = useFakePlayer(looping);
      return { player, all: usePlayAll({ ...base, ...changes, ...props, playback: player }) };
    },
    { initialProps: {} },
  );
  return {
    ...view,
    all: () => view.result.current.all,
    player: () => view.result.current.player,
    start: () => act(async () => view.result.current.all.start()),
    introEnds: () => act(() => view.result.current.all.stage?.onEnded()),
    at: (outTime: number) => act(() => view.result.current.player.setState((was) => ({ ...was, outTime }))),
    clipEnds: () =>
      act(() => view.result.current.player.setState({ playing: false, isEnded: true, outTime: CLIP_S })),
  };
}

describe("the order", () => {
  it("saves, asks for both bumpers at once, then plays intro, clip and outro", async () => {
    const run = open();
    await run.start();
    expect(flushNow).toHaveBeenCalledTimes(1);
    expect(onStart).toHaveBeenCalledTimes(1);
    expect(asked).toEqual(["/api/clips/c1/bumpers/intro/preview", "/api/clips/c1/bumpers/outro/preview"]);
    expect(run.all()).toMatchObject({ phase: "intro", stage: { showing: "intro", introUrl: "/intro.mp4", outroUrl: "/outro.mp4" } });
    expect(run.player().playing).toBe(false);
    log = [];
    run.introEnds();
    expect(log).toEqual(["seek 0 play"]);
    expect(run.all()).toMatchObject({ phase: "clip", stage: { showing: null, outroUrl: "/outro.mp4" } });
    run.clipEnds();
    expect(run.all()).toMatchObject({ phase: "outro", stage: { showing: "outro" } });
    log = [];
    run.introEnds();
    expect(log).toEqual(["seek 0"]);
    expect(run.all()).toMatchObject({ phase: "idle", stage: null, error: null });
    expect(run.player()).toMatchObject({ playing: false, outTime: 0 });
  });

  it("asks for nothing before the clip is saved", async () => {
    let saved: (ok: boolean) => void = () => {};
    flushNow.mockReturnValue(new Promise((done) => { saved = done; }));
    const run = open();
    await run.start();
    expect(run.all().phase).toBe("preparing");
    expect(asked).toEqual([]);
    await act(async () => saved(true));
    expect(asked).toHaveLength(2);
  });

  it("starts with the clip without an intro", async () => {
    const run = open({ bumpers: { intro: null, outro: CARD } });
    run.clipEnds(); // left at its end by the user
    await run.start();
    expect(asked).toEqual(["/api/clips/c1/bumpers/outro/preview"]);
    expect(run.all().phase).toBe("clip");
    expect(run.player()).toMatchObject({ playing: true, outTime: 0, isEnded: false });
  });

  it("is done at the end of the clip without an outro", async () => {
    const run = open({ bumpers: { intro: CARD, outro: null } });
    await run.start();
    run.introEnds();
    run.clipEnds();
    expect(run.all().phase).toBe("idle");
    expect(run.player()).toMatchObject({ playing: false, outTime: 0 });
  });

  it("goes on to the outro after the clip was paused, moved and played again", async () => {
    const run = open({ bumpers: { intro: null, outro: CARD } });
    await run.start();
    act(() => run.player().pause());
    act(() => run.player().seek(20));
    expect(run.all().phase).toBe("clip");
    act(() => run.player().seek(5, true));
    run.clipEnds();
    expect(run.all().phase).toBe("outro");
  });
});

describe("a teaser", () => {
  const bumpers: Bumpers = { intro: TEASER, outro: null };

  it("is played by the clip itself, which then starts over", async () => {
    const run = open({ bumpers });
    await run.start();
    expect(asked).toEqual([]);
    expect(run.all()).toMatchObject({ phase: "intro", stage: { showing: null } });
    expect(run.player()).toMatchObject({ playing: true, outTime: 5 });
    run.at(6.9);
    expect(run.all().phase).toBe("intro");
    run.at(7);
    expect(run.all().phase).toBe("clip");
    expect(run.player()).toMatchObject({ playing: true, outTime: 0 });
  });

  it("from the last seconds of the clip ends with the clip", async () => {
    const run = open({ bumpers: { intro: { ...TEASER, source_t: 38 }, outro: null } });
    await run.start();
    act(() => run.player().setState({ playing: false, isEnded: true, outTime: 29.96 }));
    expect(run.all().phase).toBe("clip");
    expect(run.player()).toMatchObject({ playing: true, outTime: 0 });
  });

  it("whose moment was cut off is told, and nothing is played", async () => {
    const run = open({ bumpers: { intro: { ...TEASER, source_t: 5 }, outro: CARD } });
    await run.start();
    expect(run.all()).toMatchObject({ phase: "idle", error: "Momen cuplikan sudah terpangkas dari klip. Pilih lagi." });
    expect([asked, log]).toEqual([[], []]);
  });
});

describe("when it cannot go on", () => {
  it("tells what the server says about a bumper", async () => {
    reply = (path) => (path.includes("/outro/") ? errorResponse("Video tidak ditemukan.") : jsonResponse(PREVIEW));
    const run = open();
    await run.start();
    expect(run.all()).toMatchObject({ phase: "idle", stage: null, error: "Video tidak ditemukan." });
  });

  it("tells that the clip could not be saved", async () => {
    flushNow.mockResolvedValue(false);
    const run = open();
    await run.start();
    expect(run.all()).toMatchObject({ phase: "idle", error: "Perubahan belum tersimpan. Coba lagi." });
    expect(asked).toEqual([]);
  });

  it("plays a locked clip, which has nothing left to save", async () => {
    flushNow.mockResolvedValue(false);
    const run = open({ locked: true });
    await run.start();
    expect(run.all().phase).toBe("intro");
  });

  it("tells that the browser would not play, and tells it no longer after the next start or change", async () => {
    const run = open();
    await run.start();
    act(() => run.all().stage?.onFailed("Tidak bisa diputar."));
    expect(run.all()).toMatchObject({ phase: "idle", error: "Tidak bisa diputar." });
    run.rerender({ docRevision: "2" });
    expect(run.all().error).toBeNull();
    run.rerender({ docRevision: "1" });
    await run.start();
    expect(run.all().error).toBeNull();
  });
});

describe("looping", () => {
  it("is off only while everything plays", async () => {
    const run = open({}, true);
    await run.start();
    expect(run.player().looping).toBe(false);
    run.introEnds();
    run.clipEnds();
    expect(run.player().looping).toBe(false);
    run.introEnds();
    expect(run.player().looping).toBe(true);
  });

  it.each([
    ["a stop", async (run: ReturnType<typeof open>) => act(() => run.all().stop())],
    ["an error", async (run: ReturnType<typeof open>) => act(() => run.all().stage?.onFailed("x"))],
    ["a change", async (run: ReturnType<typeof open>) => run.rerender({ docRevision: "2" })],
  ])("comes back after %s", async (_name, leave) => {
    const run = open({}, true);
    await run.start();
    await leave(run);
    expect(run.all().phase).toBe("idle");
    expect(run.player().looping).toBe(true);
  });

  it("does not come back on another clip", async () => {
    const run = open({}, true);
    await run.start();
    run.rerender({ clipId: "c2" });
    expect(run.player().looping).toBe(false);
  });

  it("switched on by the user ends the sequence and stays on", async () => {
    const run = open();
    await run.start();
    run.introEnds();
    act(() => run.player().setLooping(true));
    expect(run.all().phase).toBe("idle");
    expect(run.player().looping).toBe(true);
  });
});

describe("stops without leftover sound", () => {
  const leaving: Array<[string, (run: ReturnType<typeof open>) => void]> = [
    ["the document changed", (run) => run.rerender({ docRevision: "2" })],
    ["another menu opened", (run) => run.rerender({ category: "teks" })],
    ["another clip opened", (run) => run.rerender({ clipId: "c2" })],
    ["another preview took over", (run) => run.rerender({ interrupted: true })],
    ["the button was pressed", (run) => act(() => run.all().stop())],
  ];

  it.each(leaving)("during the clip, when %s", async (_name, leave) => {
    const run = open();
    await run.start();
    run.introEnds();
    expect(run.player().playing).toBe(true);
    leave(run);
    expect(run.all()).toMatchObject({ phase: "idle", stage: null });
    expect(run.player().playing).toBe(false);
  });

  it.each(leaving)("during the outro, when %s", async (_name, leave) => {
    const run = open();
    await run.start();
    run.introEnds();
    run.clipEnds();
    leave(run);
    expect(run.all()).toMatchObject({ phase: "idle", stage: null });
  });

  it.each(leaving)("an answer that comes after %s is ignored", async (_name, leave) => {
    let answer: (response: Response) => void = () => {};
    reply = () => new Promise((done) => { answer = done; });
    const run = open({ bumpers: { intro: CARD, outro: null } });
    await run.start();
    expect(run.all().phase).toBe("preparing");
    leave(run);
    await act(async () => answer(jsonResponse(PREVIEW)));
    expect(run.all()).toMatchObject({ phase: "idle", stage: null, error: null });
    expect(run.player().playing).toBe(false);
  });

  it("gives way to the clip that is started from elsewhere during a bumper", async () => {
    const run = open();
    await run.start();
    act(() => run.player().seek(3, true));
    expect(run.all().phase).toBe("idle");
    expect(run.player()).toMatchObject({ playing: true, outTime: 3 });
  });

  it("pauses the clip and drops the questions when the editor closes", async () => {
    const run = open();
    await run.start();
    run.introEnds();
    log = [];
    run.unmount();
    expect(log).toEqual(["pause"]);
  });
});
