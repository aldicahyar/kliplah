import { describe, expect, it } from "vitest";
import {
  DEFAULT_AUDIO,
  MAX_SFX,
  audioFromClip,
  musicEnd,
  type ClipAudio,
  type SfxItem,
} from "../editor/audio/clipAudio";
import { applyAudioAction } from "../editor/audio/audioEdit";

function makeSfx(overrides: Partial<SfxItem> = {}): SfxItem {
  return {
    id: "s1",
    source: "builtin",
    sound_id: "whoosh",
    start: 2.0,
    volume: 100,
    auto: false,
    ...overrides,
  };
}

function makeAudio(overrides: Partial<ClipAudio> = {}): ClipAudio {
  return {
    ...DEFAULT_AUDIO,
    sfx: [],
    ...overrides,
  };
}

describe("clipAudio helpers", () => {
  it("normalizes undefined and partial clip audio to defaults", () => {
    expect(audioFromClip(undefined)).toEqual(DEFAULT_AUDIO);
    expect(audioFromClip({ voice_volume: 50, music_volume: 10, sfx_volume: 90 })).toEqual({
      voice_volume: 50,
      music_volume: 10,
      sfx_volume: 90,
      music: null,
      sfx: [],
    });
    expect(
      audioFromClip({
        voice_volume: 100,
        music_volume: 20,
        sfx_volume: 80,
        music: { asset_id: "m1", start: 1, offset: 2, fade_in: 0.5, fade_out: 1.5, auto_level: false },
      }).music,
    ).toEqual({
      asset_id: "m1",
      start: 1,
      end: null,
      offset: 2,
      fade_in: 0.5,
      fade_out: 1.5,
      auto_level: false,
    });
  });

  it("reads the automatic level of the music", () => {
    const music = { asset_id: "m1", start: 0, end: null, offset: 0, fade_in: 0.5, fade_out: 1.5, auto_level: true };
    const read = audioFromClip({ voice_volume: 100, music_volume: 20, sfx_volume: 80, music, sfx: [] });
    expect(read.music?.auto_level).toBe(true);
  });

  it("resolves musicEnd against clip duration when end is null", () => {
    const m = { asset_id: "m1", start: 1, end: null, offset: 0, fade_in: 0.5, fade_out: 1.5, auto_level: false };
    expect(musicEnd(m, 30)).toBe(30);
    expect(musicEnd({ ...m, end: 12.5 }, 30)).toBe(12.5);
  });
});

describe("applyAudioAction", () => {
  it("setAudioVolume rounds and clamps 0..100 for each target", () => {
    const base = makeAudio();
    const a1 = applyAudioAction(base, { type: "setAudioVolume", target: "voice", value: 45.6 }, 30);
    expect(a1.voice_volume).toBe(46);
    expect(applyAudioAction(a1, { type: "setAudioVolume", target: "voice", value: 150 }, 30).voice_volume).toBe(100);
    expect(applyAudioAction(a1, { type: "setAudioVolume", target: "music", value: -10 }, 30).music_volume).toBe(0);
    expect(applyAudioAction(a1, { type: "setAudioVolume", target: "sfx", value: 62.4 }, 30).sfx_volume).toBe(62);
  });

  it("setMusic creates defaults and replaces only asset_id and offset when music exists", () => {
    const created = applyAudioAction(makeAudio(), { type: "setMusic", assetId: "m1" }, 30);
    expect(created.music).toEqual({
      asset_id: "m1",
      start: 0,
      end: null,
      offset: 0,
      fade_in: 0.5,
      fade_out: 1.5,
      auto_level: true,
    });

    const configured = makeAudio({
      music: { asset_id: "m1", start: 2, end: 12, offset: 5.5, fade_in: 1, fade_out: 2, auto_level: false },
    });
    const replaced = applyAudioAction(configured, { type: "setMusic", assetId: "m2" }, 30);
    expect(replaced.music).toEqual({
      asset_id: "m2",
      start: 2,
      end: 12,
      offset: 0,
      fade_in: 1,
      fade_out: 2,
      auto_level: false,
    });
  });

  it("setMusicAutoLevel turns the switch, and changing the song keeps it", () => {
    const first = applyAudioAction(makeAudio(), { type: "setMusic", assetId: "m1" }, 30);
    const off = applyAudioAction(first, { type: "setMusicAutoLevel", value: false }, 30);
    expect(off.music).toEqual({ ...first.music, auto_level: false });
    expect(applyAudioAction(off, { type: "setMusicAutoLevel", value: false }, 30)).toBe(off);
    expect(applyAudioAction(off, { type: "setMusic", assetId: "m2" }, 30).music?.auto_level).toBe(false);
    const empty = makeAudio();
    expect(applyAudioAction(empty, { type: "setMusicAutoLevel", value: true }, 30)).toBe(empty);
  });

  it("the first song takes the remembered volume, a replacement keeps the clip's own", () => {
    const first = applyAudioAction(makeAudio(), { type: "setMusic", assetId: "m1", volume: 12 }, 30);
    expect(first.music_volume).toBe(12);
    const second = applyAudioAction(first, { type: "setMusic", assetId: "m2", volume: 55 }, 30);
    expect(second.music?.asset_id).toBe("m2");
    expect(second.music_volume).toBe(12);
  });

  it("only the first effect sets the effects volume", () => {
    const add = (audio: ClipAudio, id: string, busVolume: number) =>
      applyAudioAction(audio, { type: "addSfx", id, source: "builtin", soundId: "pop", t: 1, busVolume }, 30);
    const first = add(makeAudio(), "a", 40);
    expect(first.sfx_volume).toBe(40);
    expect(add(first, "b", 90).sfx_volume).toBe(40);
  });

  it("automatic effects follow the same rule and an empty set changes nothing", () => {
    const items = [makeSfx({ auto: true })];
    expect(applyAudioAction(makeAudio(), { type: "replaceAutoSfx", items, busVolume: 35 }, 30).sfx_volume).toBe(35);
    const empty = makeAudio();
    expect(applyAudioAction(empty, { type: "replaceAutoSfx", items: [], busVolume: 35 }, 30)).toBe(empty);
    const manual = makeAudio({ sfx: [makeSfx({ id: "own" })] });
    expect(applyAudioAction(manual, { type: "replaceAutoSfx", items, busVolume: 35 }, 30).sfx_volume).toBe(80);
  });

  it("updateMusic clamps fade, offset, start, and turns clip-end into null", () => {
    const base = makeAudio({
      music: { asset_id: "m1", start: 0, end: null, offset: 0, fade_in: 0.5, fade_out: 1.5, auto_level: false },
    });
    const next = applyAudioAction(
      base,
      { type: "updateMusic", patch: { start: 2, end: 29.9999, offset: -3, fade_in: 9, fade_out: -1 } },
      30,
    );
    expect(next.music).toEqual({
      asset_id: "m1",
      start: 2,
      end: null,
      offset: 0,
      fade_in: 5,
      fade_out: 0,
      auto_level: false,
    });

    const shortEnd = applyAudioAction(base, { type: "updateMusic", patch: { start: 5, end: 5.2 } }, 30);
    expect(shortEnd.music?.start).toBe(5);
    expect(shortEnd.music?.end).toBe(6);
  });

  it("fitMusic resets start to 0 and end to null", () => {
    const base = makeAudio({
      music: { asset_id: "m1", start: 3, end: 15, offset: 4, fade_in: 1, fade_out: 2, auto_level: false },
    });
    expect(applyAudioAction(base, { type: "fitMusic" }, 30).music).toEqual({
      asset_id: "m1",
      start: 0,
      end: null,
      offset: 4,
      fade_in: 1,
      fade_out: 2,
      auto_level: false,
    });
  });

  it("removeMusic sets music to null", () => {
    const base = makeAudio({
      music: { asset_id: "m1", start: 0, end: null, offset: 0, fade_in: 0.5, fade_out: 1.5, auto_level: false },
    });
    expect(applyAudioAction(base, { type: "removeMusic" }, 30).music).toBeNull();
  });

  it("addSfx rounds t to 0.1, clamps to duration - 0.1, sorts, and enforces MAX_SFX", () => {
    const added = applyAudioAction(
      makeAudio({ sfx: [makeSfx({ id: "s2", start: 5 })] }),
      { type: "addSfx", id: "s1", source: "builtin", soundId: "pop", t: 7.63 },
      8,
    );
    expect(added.sfx).toEqual([
      makeSfx({ id: "s2", start: 5 }),
      { id: "s1", source: "builtin", sound_id: "pop", start: 7.6, volume: 100, auto: false },
    ]);

    const clamped = applyAudioAction(
      makeAudio(),
      { type: "addSfx", id: "late", source: "builtin", soundId: "ding", t: 99 },
      10,
    );
    expect(clamped.sfx[0].start).toBe(9.9);

    const full = makeAudio({
      sfx: Array.from({ length: MAX_SFX }, (_, i) => makeSfx({ id: `s-${i}`, start: i * 0.1 })),
    });
    expect(
      applyAudioAction(full, { type: "addSfx", id: "overflow", source: "builtin", soundId: "pop", t: 1 }, 30),
    ).toBe(full);
  });

  it("editing an automatic sfx makes it manual", () => {
    const base = makeAudio({ sfx: [makeSfx({ id: "a1", start: 2, volume: 100, auto: true })] });
    const nudged = applyAudioAction(base, { type: "updateSfx", id: "a1", patch: { start: 2.13 } }, 30);
    expect(nudged.sfx[0]).toEqual({
      id: "a1",
      source: "builtin",
      sound_id: "whoosh",
      start: 2.13,
      volume: 100,
      auto: false,
    });

    const volChanged = applyAudioAction(base, { type: "updateSfx", id: "a1", patch: { volume: 70 } }, 30);
    expect(volChanged.sfx[0].volume).toBe(70);
    expect(volChanged.sfx[0].auto).toBe(false);
  });

  it("duplicateSfx copies as manual and enforces MAX_SFX", () => {
    const base = makeAudio({ sfx: [makeSfx({ id: "a1", start: 2, volume: 65, auto: true })] });
    const dup = applyAudioAction(base, { type: "duplicateSfx", id: "a1", newId: "a2", start: 2.5 }, 30);
    expect(dup.sfx).toHaveLength(2);
    expect(dup.sfx[1]).toEqual({
      id: "a2",
      source: "builtin",
      sound_id: "whoosh",
      start: 2.5,
      volume: 65,
      auto: false,
    });

    const full = makeAudio({
      sfx: Array.from({ length: MAX_SFX }, (_, i) => makeSfx({ id: `s-${i}`, start: i * 0.1 })),
    });
    expect(applyAudioAction(full, { type: "duplicateSfx", id: "s-0", newId: "extra", start: 3 }, 30)).toBe(full);
  });

  it("removeSfx removes matching id", () => {
    const base = makeAudio({ sfx: [makeSfx({ id: "s1" }), makeSfx({ id: "s2", start: 4 })] });
    expect(applyAudioAction(base, { type: "removeSfx", id: "s1" }, 30).sfx.map((s) => s.id)).toEqual(["s2"]);
  });

  it("replaceAutoSfx keeps manual sfx", () => {
    const manual = makeSfx({ id: "m1", start: 5, auto: false });
    const oldAuto = makeSfx({ id: "old", start: 1, auto: true });
    const newAuto = makeSfx({ id: "new", start: 0, sound_id: "whoosh", auto: true });
    const base = makeAudio({ sfx: [oldAuto, manual] });
    const next = applyAudioAction(base, { type: "replaceAutoSfx", items: [newAuto] }, 30);
    expect(next.sfx.map((s) => s.id)).toEqual(["new", "m1"]);
    expect(next.sfx[0].auto).toBe(true);
    expect(next.sfx[1].auto).toBe(false);
  });

  it("returns the same object when nothing changes", () => {
    const s1 = makeSfx({ id: "s1", start: 2, volume: 80, auto: false });
    const a1 = makeSfx({ id: "a1", start: 0, volume: 100, auto: true });
    const withMusic = makeAudio({
      music: { asset_id: "m1", start: 0, end: null, offset: 0, fade_in: 0.5, fade_out: 1.5, auto_level: false },
      sfx: [a1, s1],
    });
    const empty = makeAudio();

    expect(applyAudioAction(withMusic, { type: "setAudioVolume", target: "voice", value: 100 }, 30)).toBe(withMusic);
    expect(applyAudioAction(withMusic, { type: "setMusic", assetId: "m1" }, 30)).toBe(withMusic);
    expect(applyAudioAction(empty, { type: "updateMusic", patch: { fade_in: 2 } }, 30)).toBe(empty);
    expect(applyAudioAction(withMusic, { type: "updateMusic", patch: { fade_in: 0.5 } }, 30)).toBe(withMusic);
    expect(applyAudioAction(withMusic, { type: "fitMusic" }, 30)).toBe(withMusic);
    expect(applyAudioAction(empty, { type: "removeMusic" }, 30)).toBe(empty);
    expect(applyAudioAction(withMusic, { type: "addSfx", id: "s1", source: "builtin", soundId: "pop", t: 1 }, 30)).toBe(withMusic);
    expect(applyAudioAction(withMusic, { type: "updateSfx", id: "missing", patch: { volume: 10 } }, 30)).toBe(withMusic);
    expect(applyAudioAction(withMusic, { type: "updateSfx", id: "s1", patch: { volume: 80, start: 2 } }, 30)).toBe(withMusic);
    expect(applyAudioAction(withMusic, { type: "duplicateSfx", id: "missing", newId: "x", start: 1 }, 30)).toBe(withMusic);
    expect(applyAudioAction(withMusic, { type: "removeSfx", id: "missing" }, 30)).toBe(withMusic);
    expect(applyAudioAction(withMusic, { type: "replaceAutoSfx", items: [a1] }, 30)).toBe(withMusic);
  });
});
