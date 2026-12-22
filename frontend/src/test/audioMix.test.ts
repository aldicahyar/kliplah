import { describe, expect, it } from "vitest";
import cases from "../../../shared/audio_mix_cases.json";
import { dbToGain, headroom, musicState, sfxGain, voiceGainDb, voiceLevel } from "../editor/audio/mixMath";

describe("audio mixMath (shared/audio_mix_cases.json)", () => {
  it("matches every voice gain case within 0.001", () => {
    for (const c of cases.voice) {
      expect(voiceGainDb(c.lufs)).toBeCloseTo(c.db, 3);
    }
  });

  it("matches every music state case within 0.001", () => {
    for (const c of cases.music) {
      const actual = musicState(c.t, {
        start: c.music.start,
        end: c.music.end,
        offset: c.music.offset,
        fadeIn: c.music.fade_in,
        fadeOut: c.music.fade_out,
        songDuration: c.song_duration,
      });
      if (c.expected === null) {
        expect(actual).toBeNull();
      } else {
        expect(actual).not.toBeNull();
        expect(Math.abs(actual!.songT - c.expected.song_t)).toBeLessThanOrEqual(0.001);
        expect(Math.abs(actual!.gain - c.expected.gain)).toBeLessThanOrEqual(0.001);
      }
    }
  });

  it("matches every sfx gain case within 0.001", () => {
    for (const c of cases.sfx) {
      expect(Math.abs(sfxGain(c.sfx_volume, c.volume) - c.gain)).toBeLessThanOrEqual(0.001);
    }
  });

  it("computes headroom and voiceLevel clamped to 1", () => {
    expect(dbToGain(0)).toBeCloseTo(1, 6);
    expect(headroom(6)).toBeCloseTo(1 / dbToGain(6), 6);
    expect(headroom(-4)).toBe(1);
    expect(voiceLevel(6, 100)).toBeCloseTo(1, 3);
    expect(voiceLevel(-4, 100)).toBeCloseTo(0.631, 3);
    expect(voiceLevel(-4, 50)).toBeCloseTo(0.3155, 3);
  });
});
