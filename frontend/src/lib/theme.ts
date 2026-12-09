export type ThemePreference = "auto" | "dark" | "light";
export type ThemeMode = "dark" | "light";

export const THEME_STORAGE_KEY = "kliplah:theme";

export function readThemePreference(): ThemePreference {
  try {
    const stored = window.localStorage.getItem(THEME_STORAGE_KEY);
    if (stored === "auto" || stored === "dark" || stored === "light") {
      return stored;
    }
  } catch {
    // Ignore storage errors in restricted environments.
  }
  return "dark";
}

export function persistThemePreference(pref: ThemePreference): void {
  try {
    window.localStorage.setItem(THEME_STORAGE_KEY, pref);
  } catch {
    // Ignore storage errors in restricted environments.
  }
}

export function getSystemPrefersLight(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-color-scheme: light)").matches
  );
}

export function resolveTheme(pref: ThemePreference, systemPrefersLight: boolean): ThemeMode {
  if (pref === "auto") {
    return systemPrefersLight ? "light" : "dark";
  }
  return pref;
}

export function applyThemeClass(theme: ThemeMode): void {
  const root = document.documentElement;
  root.classList.remove("theme-dark", "theme-light");
  root.classList.add(theme === "light" ? "theme-light" : "theme-dark");
}
