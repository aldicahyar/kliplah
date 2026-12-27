import { useEffect } from "react";
import { useFonts } from "../api/system";
import { ensureFontLoaded } from "./fontLoader";

/** Loads each unique non-empty bundled font family through `ensureFontLoaded` once the catalog arrives. */
export function usePreviewFonts(families: ReadonlyArray<string | null | undefined>): void {
  const { data: fonts } = useFonts();
  const key = [...new Set(families.filter((f): f is string => Boolean(f)))].sort().join("\0");

  useEffect(() => {
    if (!fonts || !key) return;
    const needed = new Set(key.split("\0"));
    for (const font of fonts) {
      if (needed.has(font.family)) {
        void ensureFontLoaded(font.family, font.file_url);
      }
    }
  }, [fonts, key]);
}
