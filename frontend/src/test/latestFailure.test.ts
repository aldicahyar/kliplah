import { describe, expect, it } from "vitest";
import { latestFailure } from "../lib/latestFailure";

describe("lib/latestFailure", () => {
  it("returns the message of the most recently submitted failure", () => {
    expect(
      latestFailure([
        { message: "lama", at: 1 },
        { message: undefined, at: 9 },
        { message: "baru", at: 5 },
      ]),
    ).toBe("baru");
  });

  it("prefers the later entry on a tie and returns null without failures", () => {
    expect(latestFailure([{ message: "a", at: 3 }, { message: "b", at: 3 }])).toBe("b");
    expect(latestFailure([{ message: null, at: 3 }])).toBeNull();
  });
});
