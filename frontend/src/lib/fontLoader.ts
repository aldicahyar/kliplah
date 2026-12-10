const loadedFonts = new Map<string, Promise<void>>();

export function ensureFontLoaded(family: string, fileUrl: string): Promise<void> {
  if (!family || !fileUrl) return Promise.resolve();
  const existing = loadedFonts.get(family);
  if (existing) return existing;
  if (typeof FontFace === "undefined" || typeof document === "undefined" || !("fonts" in document)) {
    const p = Promise.resolve();
    loadedFonts.set(family, p);
    return p;
  }
  const p = (async () => {
    try {
      const face = new FontFace(family, `url(${fileUrl})`);
      const loaded = await face.load();
      document.fonts.add(loaded);
    } catch {
      // Ignore font load errors in preview; browser falls back to system font.
    }
  })();
  loadedFonts.set(family, p);
  return p;
}
