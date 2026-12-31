import { describe, expect, it } from "vitest";
import cases from "../../../shared/audio_mix_cases.json";
import { autoLevelBoost, autoLevelGain, autoLevelRamp, type QuietPart } from "../editor/audio/autoLevel";
import type { FadeRamp } from "../editor/audio/audioPlan";

const DURATION = 20;
const BOOST = 2.25;
const QUIET: QuietPart[] = [
  { start: 0, end: 2 },
  { start: 5, end: 6 },
  { start: 17, end: 20 },
];

function valueAt(ramp: FadeRamp, t: number): number {
  const next = ramp.findIndex(([at]) => at >= t - 1e-9);
  if (next === 0) return ramp[0][1];
  const [t0, v0] = ramp[next - 1];
  const [t1, v1] = ramp[next];
  return v0 + ((v1 - v0) * (t - t0)) / (t1 - t0);
}

describe("autoLevel", () => {
  it("matches the renderer (shared/audio_mix_cases.json)", () => {
    expect(cases.auto_level.length).toBeGreaterThan(12);
    for (const c of cases.auto_level) {
      const quiet = c.quiet.map(([start, end]) => ({ start, end }));
      expect(autoLevelGain(c.t, quiet, c.duration, autoLevelBoost(c.music_volume))).toBeCloseTo(c.gain, 4);
    }
  });

  it.each([0, 0.4, 5.25, 5.9, 12, 18.5])("the ramp from %s s follows the level", (fromT) => {
    const ramp = autoLevelRamp(fromT, DURATION, QUIET, DURATION, BOOST);
    expect(ramp[0]).toEqual([0, autoLevelGain(fromT, QUIET, DURATION, BOOST)]);
    for (let i = 0; i <= 200; i += 1) {
      const t = ((DURATION - fromT) * i) / 200;
      expect(valueAt(ramp, t)).toBeCloseTo(autoLevelGain(fromT + t, QUIET, DURATION, BOOST), 6);
    }
  });
});
