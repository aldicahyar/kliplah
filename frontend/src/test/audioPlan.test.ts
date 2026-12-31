import { describe, expect, it } from "vitest";
import { DEFAULT_AUDIO, type ClipAudio } from "../editor/audio/clipAudio";
import { planSounds, scheduleKey } from "../editor/audio/audioPlan";

function durationLookup(map: Record<string, number>) {
  return (key: string) => (key in map ? map[key] : null);
}

describe("planSounds", () => {
  it("plans music and sfx from t = 0", () => {
    const audio: ClipAudio = {
      ...DEFAULT_AUDIO,
      music: { asset_id: "m1", start: 0, end: null, offset: 1, fade_in: 0.5, fade_out: 1.5, auto_level: false },
      sfx: [{ id: "s1", source: "builtin", sound_id: "whoosh", start: 2.0, volume: 80, auto: false }],
    };
    const plan = planSounds(audio, 10, 0, durationLookup({ "asset:m1": 5, "builtin:whoosh": 0.6 }), []);
    expect(plan).toHaveLength(2);
    const music = plan.find((p) => p.key === "music")!;
    expect(music).toMatchObject({
      soundKey: "asset:m1",
      bus: "music",
      delay: 0,
      bufferOffset: 1,
      length: 10,
      loopFrom: 1,
    });
    expect(music.fadeIn).toEqual([
      [0, 0],
      [0.5, 1],
    ]);
    expect(music.fadeOut).toEqual([
      [8.5, 1],
      [10, 0],
    ]);

    const sfx = plan.find((p) => p.key === "s1")!;
    expect(sfx).toMatchObject({
      key: "s1",
      soundKey: "builtin:whoosh",
      bus: "sfx",
      delay: 2,
      bufferOffset: 0,
      loopFrom: null,
      fadeIn: [],
      fadeOut: [],
    });
    expect(sfx.length).toBeCloseTo(0.6, 6);
  });

  it("starts from the middle of an sfx and inside fades and after loop point", () => {
    const audio: ClipAudio = {
      ...DEFAULT_AUDIO,
      music: { asset_id: "m1", start: 0, end: 10, offset: 0.5, fade_in: 2, fade_out: 2, auto_level: false },
      sfx: [{ id: "s1", source: "builtin", sound_id: "clap", start: 1.0, volume: 100, auto: false }],
    };
    const plan = planSounds(audio, 10, 1.25, durationLookup({ "asset:m1": 3, "builtin:clap": 1.0 }), []);
    const sfx = plan.find((p) => p.key === "s1")!;
    expect(sfx.delay).toBe(0);
    expect(sfx.bufferOffset).toBeCloseTo(0.25, 6);
    expect(sfx.length).toBeCloseTo(0.75, 6);

    const music = plan.find((p) => p.key === "music")!;
    expect(music.bufferOffset).toBeCloseTo(1.75, 6);
    expect(music.fadeIn[0][0]).toBe(0);
    expect(music.fadeIn[0][1]).toBeCloseTo(1.25 / 2, 6);
    expect(music.fadeIn[1][0]).toBeCloseTo(0.75, 6);
    expect(music.fadeIn[1][1]).toBe(1);

    const afterLoop = planSounds(audio, 10, 3.5, durationLookup({ "asset:m1": 3, "builtin:clap": 1.0 }), []);
    const mAfter = afterLoop.find((p) => p.key === "music")!;
    expect(mAfter.bufferOffset).toBeCloseTo(1.5, 6);
    expect(mAfter.fadeIn).toEqual([]);
    expect(afterLoop.find((p) => p.key === "s1")).toBeUndefined();
  });

  it("delays music that starts later, clips sfx at clip end, and skips unknown durations", () => {
    const audio: ClipAudio = {
      ...DEFAULT_AUDIO,
      music: { asset_id: "m1", start: 4, end: 10, offset: 0, fade_in: 0, fade_out: 0, auto_level: false },
      sfx: [
        { id: "s1", source: "builtin", sound_id: "long", start: 9.7, volume: 100, auto: false },
        { id: "s2", source: "asset", sound_id: "missing", start: 1, volume: 100, auto: false },
      ],
    };
    const plan = planSounds(audio, 10, 1, durationLookup({ "asset:m1": 6, "builtin:long": 2.0 }), []);
    expect(plan.find((p) => p.key === "music")?.delay).toBeCloseTo(3, 6);
    expect(plan.find((p) => p.key === "s1")?.length).toBeCloseTo(0.3, 6);
    expect(plan.find((p) => p.key === "s2")).toBeUndefined();
  });

  it("scheduleKey ignores volume changes and changes on timing/sound changes", () => {
    const a: ClipAudio = {
      ...DEFAULT_AUDIO,
      voice_volume: 100,
      music_volume: 20,
      sfx_volume: 80,
      music: { asset_id: "m1", start: 0, end: null, offset: 0, fade_in: 0.5, fade_out: 1.5, auto_level: false },
      sfx: [{ id: "s1", source: "builtin", sound_id: "pop", start: 2, volume: 100, auto: false }],
    };
    const b: ClipAudio = {
      ...a,
      voice_volume: 40,
      music_volume: 90,
      sfx_volume: 10,
      sfx: [{ ...a.sfx[0], volume: 25 }],
    };
    expect(scheduleKey(a, [])).toBe(scheduleKey(b, []));
    expect(scheduleKey({ ...a, sfx: [{ ...a.sfx[0], start: 2.1 }] }, [])).not.toBe(scheduleKey(a, []));
  });

  describe("music that rises in the quiet parts", () => {
    const quiet = [{ start: 5, end: 8 }];
    const audio: ClipAudio = {
      ...DEFAULT_AUDIO,
      music_volume: 20,
      music: { asset_id: "m1", start: 2, end: null, offset: 0, fade_in: 0, fade_out: 0, auto_level: true },
      sfx: [{ id: "s1", source: "builtin", sound_id: "pop", start: 9, volume: 100, auto: false }],
    };
    const plan = (from: number, a: ClipAudio = audio) =>
      planSounds(a, 20, from, durationLookup({ "asset:m1": 30, "builtin:pop": 1 }), quiet);
    const levelOf = (from: number, a?: ClipAudio) => plan(from, a).find((p) => p.key === "music")?.autoLevel;

    it("counts from the playhead, starting when the music is heard", () => {
      const level = levelOf(1)!;
      const expected = [[1, 1], [4, 1], [4.5, 2.25], [6.7, 2.25], [7, 1], [19, 1]];
      expect(level).toHaveLength(expected.length);
      level.forEach((point, i) => {
        expect(point[0]).toBeCloseTo(expected[i][0], 6);
        expect(point[1]).toBeCloseTo(expected[i][1], 6);
      });
    });

    it("starts high in the middle of a quiet part", () => {
      expect(levelOf(6)?.[0]).toEqual([0, 2.25]);
    });

    it("has no ramp when off, when the voice is muted, or for effects", () => {
      const { music } = audio;
      expect(levelOf(0, { ...audio, music: music && { ...music, auto_level: false } })).toEqual([]);
      expect(levelOf(0, { ...audio, voice_volume: 0 })).toEqual([]);
      expect(plan(0).find((p) => p.key === "s1")?.autoLevel).toEqual([]);
    });

    it("the schedule changes with the quiet parts, the switch and the cap, not with a slider below it", () => {
      const key = scheduleKey(audio, quiet);
      expect(scheduleKey({ ...audio, music_volume: 30 }, quiet)).toBe(key);
      expect(scheduleKey({ ...audio, music_volume: 60 }, quiet)).not.toBe(key);
      expect(scheduleKey(audio, [])).not.toBe(key);
      const outside = [{ start: 0, end: 1.5 }];
      for (const none of [[], outside]) {
        expect(scheduleKey({ ...audio, music_volume: 60 }, none)).toBe(scheduleKey(audio, none));
      }
      expect(scheduleKey({ ...audio, voice_volume: 0 }, quiet)).not.toBe(key);
    });
  });
});
