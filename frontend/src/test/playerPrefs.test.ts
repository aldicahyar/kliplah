import { afterEach, describe, expect, it, vi } from "vitest";
import {
  PLAYER_PREFS_KEY,
  readPlayerPrefs,
  writePlayerPrefs,
} from "../lib/playerPrefs";

describe("playerPrefs", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
  });

  it("returns defaults for missing, broken or out-of-range values", () => {
    expect(readPlayerPrefs()).toEqual({ volume: 1, muted: false, rate: 1 });
    localStorage.setItem(PLAYER_PREFS_KEY, "{bukan json");
    expect(readPlayerPrefs()).toEqual({ volume: 1, muted: false, rate: 1 });
    localStorage.setItem(PLAYER_PREFS_KEY, JSON.stringify({ volume: 7, muted: "ya", rate: 3 }));
    expect(readPlayerPrefs()).toEqual({ volume: 1, muted: false, rate: 1 });
  });

  it("round-trips saved prefs", () => {
    writePlayerPrefs({ volume: 0.4, muted: true, rate: 1.5 });
    expect(readPlayerPrefs()).toEqual({ volume: 0.4, muted: true, rate: 1.5 });
  });

  it("does not throw when storage throws", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("x");
    });
    expect(readPlayerPrefs()).toEqual({ volume: 1, muted: false, rate: 1 });
  });
});
