import { beforeEach, describe, expect, it } from "vitest";
import {
  RECENT_SEARCHES_KEY,
  clearRecentSearches,
  pushRecentSearch,
  readRecentSearches,
} from "../lib/recentSearches";

describe("lib/recentSearches", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it("pushRecentSearch: dedupe tanpa beda huruf besar, terbaru di depan, maks 5", () => {
    pushRecentSearch("Podcast");
    pushRecentSearch("Rapat");
    pushRecentSearch("podcast");
    expect(readRecentSearches()).toEqual(["podcast", "Rapat"]);

    pushRecentSearch("Satu");
    pushRecentSearch("Dua");
    pushRecentSearch("Tiga");
    pushRecentSearch("Empat");
    expect(readRecentSearches()).toEqual(["Empat", "Tiga", "Dua", "Satu", "podcast"]);
  });

  it("readRecentSearches: JSON rusak -> []", () => {
    window.localStorage.setItem(RECENT_SEARCHES_KEY, "{not-valid");
    expect(readRecentSearches()).toEqual([]);
  });

  it("clearRecentSearches mengosongkan penyimpanan", () => {
    pushRecentSearch("Podcast");
    clearRecentSearches();
    expect(readRecentSearches()).toEqual([]);
  });
});
