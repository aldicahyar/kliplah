import { beforeEach, describe, expect, it } from "vitest";
import {
  THEME_STORAGE_KEY,
  applyThemeClass,
  persistThemePreference,
  readThemePreference,
  resolveTheme,
} from "../lib/theme";

describe("lib/theme", () => {
  beforeEach(() => {
    window.localStorage.clear();
    document.documentElement.className = "";
  });

  it("readThemePreference: kosong atau tak dikenal -> dark; nilai valid terbaca", () => {
    expect(readThemePreference()).toBe("dark");
    window.localStorage.setItem(THEME_STORAGE_KEY, "invalid");
    expect(readThemePreference()).toBe("dark");
    window.localStorage.setItem(THEME_STORAGE_KEY, "light");
    expect(readThemePreference()).toBe("light");
    window.localStorage.setItem(THEME_STORAGE_KEY, "auto");
    expect(readThemePreference()).toBe("auto");
    window.localStorage.setItem(THEME_STORAGE_KEY, "dark");
    expect(readThemePreference()).toBe("dark");
  });

  it("persistThemePreference menyimpan nilai ke localStorage", () => {
    persistThemePreference("auto");
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe("auto");
  });

  it("resolveTheme memetakan auto ke sistem dan menjaga dark/light eksplisit", () => {
    expect(resolveTheme("auto", true)).toBe("light");
    expect(resolveTheme("auto", false)).toBe("dark");
    expect(resolveTheme("light", false)).toBe("light");
    expect(resolveTheme("dark", true)).toBe("dark");
  });

  it("applyThemeClass memasang kelas tema di html", () => {
    applyThemeClass("light");
    expect(document.documentElement).toHaveClass("theme-light");
    expect(document.documentElement).not.toHaveClass("theme-dark");
    applyThemeClass("dark");
    expect(document.documentElement).toHaveClass("theme-dark");
    expect(document.documentElement).not.toHaveClass("theme-light");
  });
});
