const NO_SPACE_LANGS = new Set(["ja", "zh", "th"]);

function baseLang(language: string | null | undefined): string {
  return (language ?? "").trim().toLowerCase().replace(/_/g, "-").split("-")[0];
}

export function isNoSpaceLanguage(language: string | null | undefined): boolean {
  return NO_SPACE_LANGS.has(baseLang(language));
}

export function tokenizeSubtitle(text: string, language?: string | null): string[] {
  if (isNoSpaceLanguage(language)) {
    return Array.from(text).filter((ch) => !/\s/.test(ch));
  }
  return text.trim().split(/\s+/).filter(Boolean);
}
