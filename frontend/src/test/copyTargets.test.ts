import { describe, expect, it } from "vitest";
import {
  buildCopyGroups,
  copyDoneMessage,
  defaultTicked,
  mergeMusic,
  renderLock,
  targetLabel,
  undoDoneMessage,
  type CopyTarget,
} from "../editor/audio/copyTargets";
import { makeAudio, makeEffect, makeListClip, makeSong, renderJob } from "./copyMusicHelpers";

const NONE: ReadonlySet<string> = new Set();
const OPEN = { clipId: "a", projectId: "p1" };

describe("renderLock", () => {
  it("matches the editor's own lock", () => {
    expect(renderLock({ status: "rendering", active_render_job: null })).toBe("sedang dirender");
    expect(renderLock({ status: "approved", active_render_job: renderJob("running") })).toBe("sedang dirender");
    expect(renderLock({ status: "approved", active_render_job: renderJob("queued") })).toBe("menunggu render");
    expect(renderLock({ status: "approved", active_render_job: null })).toBeNull();
  });
});

describe("buildCopyGroups", () => {
  it("leaves out the open clip and rejected clips, and drops empty groups", () => {
    const clips = [
      makeListClip("a"),
      makeListClip("b", { status: "rejected", project_id: "p2" }),
      makeListClip("c"),
    ];
    const groups = buildCopyGroups(clips, OPEN, NONE);
    expect(groups.map((g) => g.targets.map((t) => t.id))).toEqual([["c"]]);
  });

  it("puts this video first, other videos in list order, compilations last", () => {
    const clips = [
      makeListClip("k", { project_id: null, project_title: null }),
      makeListClip("x", { project_id: "p3", project_title: "Wawancara" }),
      makeListClip("y", { project_id: "p2", project_title: null }),
      makeListClip("b"),
    ];
    const groups = buildCopyGroups(clips, OPEN, NONE);
    expect(groups.map((g) => [g.title, g.current])).toEqual([
      ["Video ini", true],
      ["Wawancara", false],
      ["Video tanpa judul", false],
      ["Kompilasi", false],
    ]);
  });

  it("has no group for this video when the open clip is a compilation", () => {
    const clips = [makeListClip("k", { project_id: null }), makeListClip("b")];
    const groups = buildCopyGroups(clips, { clipId: "a", projectId: null }, NONE);
    expect(groups.map((g) => [g.title, g.current])).toEqual([
      ["Podcast", false],
      ["Kompilasi", false],
    ]);
  });

  it("orders the clips of a video by rank and names those without a hook", () => {
    const clips = [makeListClip("c", { rank: 3 }), makeListClip("b", { rank: 2, hook_text: "  " })];
    const [group] = buildCopyGroups(clips, OPEN, NONE);
    expect(group.targets.map((t) => t.title)).toEqual(["Klip tanpa judul", "Klip c"]);
  });

  it("blocks a clip when any of its source videos is unavailable", () => {
    const pieces = [
      { project_id: "p1", start: 0, end: 5 },
      { project_id: "p2", start: 0, end: 5 },
    ];
    const clips = [
      makeListClip("k", { project_id: null, pieces }),
      makeListClip("m", { project_id: null, pieces, active_render_job: renderJob("queued"), rank: 2 }),
      makeListClip("b"),
    ];
    const groups = buildCopyGroups(clips, OPEN, new Set(["p2"]));
    expect(groups.map((g) => g.targets.map((t) => t.blocked))).toEqual([
      [null],
      ["video diarsipkan", "menunggu render"],
    ]);
  });
});

describe("defaultTicked", () => {
  it("ticks only clips of this video without music, not rendered and not blocked", () => {
    const clips = [
      makeListClip("b"),
      makeListClip("c", { audio: makeAudio({ music: makeSong() }) }),
      makeListClip("d", { status: "rendered" }),
      makeListClip("e", { status: "rendering" }),
      makeListClip("f", { project_id: "p2" }),
    ];
    expect([...defaultTicked(buildCopyGroups(clips, OPEN, NONE))]).toEqual(["b"]);
  });
});

describe("texts", () => {
  const target: CopyTarget = {
    id: "a", title: "Judul", aspect: "9:16", hasMusic: true, rendered: true, blocked: null,
  };

  it("labels a row with its ratio and everything the user should know", () => {
    expect(targetLabel(target)).toBe("Judul · 9:16 · sudah ada musik · perlu render ulang");
    expect(targetLabel({ ...target, hasMusic: false, rendered: false })).toBe("Judul · 9:16");
    expect(targetLabel({ ...target, blocked: "menunggu render" })).toBe("Judul · 9:16 · menunggu render");
  });

  it("words the results", () => {
    expect(copyDoneMessage(5)).toBe("Musik dipakai di 5 klip.");
    expect(undoDoneMessage({ restored: 2, changed: 1, locked: 0, failed: 0 })).toBe(
      "2 klip dikembalikan. 1 klip dilewati karena sudah diubah lagi.",
    );
    expect(undoDoneMessage({ restored: 0, changed: 0, locked: 1, failed: 2 })).toBe(
      "0 klip dikembalikan. 1 klip dilewati karena menunggu atau sedang dirender. 2 klip gagal dikembalikan.",
    );
  });
});

describe("mergeMusic", () => {
  it("takes song and volumes from the source and keeps the target's effects", () => {
    const source = makeAudio({
      voice_volume: 90, music_volume: 12, sfx_volume: 60, music: makeSong({ auto_level: true }), sfx: [makeEffect("own")],
    });
    const target = makeAudio({ sfx: [makeEffect("t1"), makeEffect("t2")] });
    const merged = mergeMusic(source, target);
    expect(merged).toEqual({ ...source, sfx: target.sfx });
    expect(merged.sfx).toBe(target.sfx);
    expect(merged.music?.auto_level).toBe(true);
  });
});
