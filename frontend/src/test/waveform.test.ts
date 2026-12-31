import { describe, expect, it } from "vitest";
import { PEAKS_PER_S, loopMarks, musicWave, peaksOf, wavePath } from "../editor/audio/waveform";

describe("waveform helpers", () => {
  it("computes peaks per second across stereo channels", () => {
    expect(PEAKS_PER_S).toBe(20);
    const chL = new Float32Array(2000).fill(0.2);
    const chR = new Float32Array(2000).fill(-0.8);
    const peaks = peaksOf([chL, chR], 1000); // 2 seconds * 20 = 40 bins
    expect(peaks).toHaveLength(40);
    expect(peaks[0]).toBeCloseTo(0.8, 5);
  });

  it("computes loopMarks for looping music with offset", () => {
    const marks = loopMarks(
      { asset_id: "m1", start: 0, end: 10, offset: 0.5, fade_in: 0, fade_out: 0, auto_level: false },
      10,
      3,
    );
    expect(marks).toEqual([2.5, 5, 7.5]);
  });

  it("applies repeat and fade envelope in musicWave and builds SVG wavePath", () => {
    const peaks = Array(60).fill(1); // 3 s at 20/s
    const wave = musicWave(
      peaks,
      { asset_id: "m1", start: 0, end: 10, offset: 0, fade_in: 2, fade_out: 2, auto_level: false },
      10,
      3,
      20,
    );
    expect(wave).toHaveLength(20);
    expect(wave[0]).toBeCloseTo(0, 2);
    expect(wave[10]).toBeCloseTo(1, 2);
    expect(wave[wave.length - 1]).toBeLessThan(0.5);

    const path = wavePath([0, 0.5, 1], 100, 20);
    expect(path.startsWith("M")).toBe(true);
    expect(path).toContain("L");
    expect(wavePath([], 100, 20)).toBe("");
  });
});
