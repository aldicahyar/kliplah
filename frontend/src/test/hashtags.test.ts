import { describe, expect, it } from "vitest";
import { formatHashtags, parseHashtags } from "../lib/hashtags";

describe("hashtags", () => {
  it("splits whitespace, prepends #, drops empty and case-insensitive duplicates keeping first", () => {
    expect(parseHashtags("klip #Klip  #lucu")).toEqual(["#klip", "#lucu"]);
    expect(parseHashtags("  #Satu   dua  #DUA  ")).toEqual(["#Satu", "#dua"]);
    expect(parseHashtags("   #   ")).toEqual([]);
  });

  it("formats hashtags as space-separated string", () => {
    expect(formatHashtags(["#klip", "#lucu"])).toBe("#klip #lucu");
    expect(formatHashtags([])).toBe("");
  });
});
