import { beforeEach, describe, expect, it, vi } from "vitest";
import { fetchClip, patchClip, type ClipWithStyleOut } from "../api/clips";
import { copyMusicTo, joinCopied, undoCopy, type CopiedClip } from "../editor/audio/copyMusicRun";
import type { CopyTarget } from "../editor/audio/copyTargets";
import { makeAudio, makeEffect, makeFullClip, makeSong, renderJob } from "./copyMusicHelpers";

vi.mock("../api/clips", async (original) => ({
  ...(await original<typeof import("../api/clips")>()),
  fetchClip: vi.fn(),
  patchClip: vi.fn(),
}));

const fetchMock = vi.mocked(fetchClip);
const patchMock = vi.mocked(patchClip);
const source = makeAudio({ music_volume: 12, music: makeSong(), sfx: [makeEffect("milik-asal")] });

function target(id: string, overrides: Partial<CopyTarget> = {}): CopyTarget {
  return { id, title: id, aspect: "9:16", hasMusic: false, rendered: false, blocked: null, ...overrides };
}

function hooks() {
  return { onStep: vi.fn(), onSaved: vi.fn() };
}

/** A small server: clips by id, and a PATCH that stores the audio it is given. */
let server: Map<string, ClipWithStyleOut>;

beforeEach(() => {
  server = new Map(["a", "b", "c"].map((id) => [id, makeFullClip(id)]));
  const read = (id: string) => {
    const clip = server.get(id);
    if (!clip) throw new Error("Klip tidak ditemukan.");
    return clip;
  };
  fetchMock.mockReset().mockImplementation(async (id) => read(id));
  patchMock.mockReset().mockImplementation(async (id, patch) => {
    const next = { ...read(id), audio: patch.audio ?? undefined };
    server.set(id, next);
    return next;
  });
});

describe("copyMusicTo", () => {
  it("reads each clip again and sends its latest effects back with the new music", async () => {
    const latest = makeEffect("baru");
    server.set("a", makeFullClip("a", { audio: makeAudio({ sfx: [latest] }) }));
    const spies = hooks();
    const result = await copyMusicTo([target("a")], source, spies);
    expect(patchMock).toHaveBeenCalledWith("a", { audio: { ...source, sfx: [latest] } });
    expect(result.copied).toEqual([
      { id: "a", before: makeAudio({ sfx: [latest] }), applied: { ...source, sfx: [latest] } },
    ]);
    expect(spies.onSaved).toHaveBeenCalledWith(server.get("a"));
  });

  it("works one clip at a time and reports its steps", async () => {
    let finishFirst = () => {};
    patchMock.mockImplementationOnce(
      (id) => new Promise((resolve) => { finishFirst = () => resolve(makeFullClip(id)); }),
    );
    const spies = hooks();
    const running = copyMusicTo([target("a"), target("b")], source, spies);
    await vi.waitFor(() => expect(patchMock).toHaveBeenCalledTimes(1));
    expect(spies.onStep.mock.calls).toEqual([[1]]);
    finishFirst();
    await running;
    expect(spies.onStep.mock.calls).toEqual([[1], [2]]);
    expect(patchMock).toHaveBeenCalledTimes(2);
  });

  it("keeps going after a failure and returns the server's reason", async () => {
    patchMock.mockImplementation(async (id) => {
      if (id === "b") throw new Error("Lagu tidak ditemukan.");
      return makeFullClip(id, { audio: source });
    });
    const result = await copyMusicTo([target("a"), target("b"), target("c")], source, hooks());
    expect(result.copied.map((c) => c.id)).toEqual(["a", "c"]);
    expect(result.failed).toEqual({ b: "Lagu tidak ditemukan." });
    expect(result.retry).toEqual(["b"]);
  });

  it("does not touch a clip that joined the render queue meanwhile", async () => {
    server.set("a", makeFullClip("a", { active_render_job: renderJob("queued") }));
    server.set("b", makeFullClip("b", { status: "rendering" }));
    const result = await copyMusicTo([target("a"), target("b")], source, hooks());
    expect(result.failed).toEqual({ a: "Klip ini menunggu render.", b: "Klip ini sedang dirender." });
    expect(patchMock).not.toHaveBeenCalled();
  });

  it("does not replace music the list did not show", async () => {
    const other = makeSong({ asset_id: "lagu-lain" });
    server.set("a", makeFullClip("a", { audio: makeAudio({ music: other }) }));
    server.set("b", makeFullClip("b", { audio: makeAudio({ music: other }) }));
    const result = await copyMusicTo([target("a"), target("b", { hasMusic: true })], source, hooks());
    expect(result.failed).toEqual({
      a: "Klip ini sekarang sudah punya musik. Centang bila ingin menggantinya.",
    });
    expect(result.retry).toEqual([]);
    expect(patchMock.mock.calls.map(([id]) => id)).toEqual(["b"]);
  });

  it("remembers what the server stored, not what was sent", async () => {
    patchMock.mockResolvedValue(makeFullClip("a", { audio: { ...source, music: makeSong({ end: null }), sfx: [] } }));
    const sent = { ...source, music: makeSong({ end: 12 }) };
    const { copied } = await copyMusicTo([target("a")], sent, hooks());
    expect(copied[0]?.applied.music?.end).toBeNull();
  });
});

describe("undoCopy", () => {
  const before = makeAudio({ sfx: [makeEffect("t1")] });
  const applied = { ...source, sfx: before.sfx };
  const copied = (id: string): CopiedClip => ({ id, before, applied });

  it("restores a clip only while its audio is still the copied one", async () => {
    server.set("a", makeFullClip("a", { audio: applied }));
    server.set("b", makeFullClip("b", { audio: { ...applied, music_volume: 40 } }));
    server.set("c", makeFullClip("c", { audio: applied, active_render_job: renderJob("queued") }));
    const onSaved = vi.fn();
    const counts = await undoCopy(["a", "b", "c", "hilang"].map(copied), onSaved);
    expect(counts).toEqual({ restored: 1, changed: 1, locked: 1, failed: 1 });
    expect(patchMock.mock.calls).toEqual([["a", { audio: before }]]);
    expect(onSaved).toHaveBeenCalledTimes(1);
  });
});

describe("joinCopied", () => {
  const first = makeAudio();
  const second = makeAudio({ music: makeSong(), music_volume: 12 });
  const third = makeAudio({ music: makeSong({ offset: 9 }) });

  it("keeps the oldest audio of a clip that got the music twice", () => {
    const joined = joinCopied(
      [{ id: "a", before: first, applied: second }],
      [
        { id: "a", before: second, applied: third },
        { id: "b", before: first, applied: third },
      ],
    );
    expect(joined).toEqual([
      { id: "a", before: first, applied: third },
      { id: "b", before: first, applied: third },
    ]);
  });

  it("never goes back past an edit made in between", () => {
    const edited = makeAudio({ music_volume: 77 });
    expect(
      joinCopied([{ id: "a", before: first, applied: second }], [{ id: "a", before: edited, applied: third }]),
    ).toEqual([{ id: "a", before: edited, applied: third }]);
  });
});
