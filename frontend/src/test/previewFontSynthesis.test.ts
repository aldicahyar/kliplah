import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const globalCss = readFileSync(resolve(process.cwd(), "src/styles/global.css"), "utf-8");

/** Selectors of every rule that turns synthetic font styles off. */
function selectorsWithoutSynthesis(css: string): string[] {
  const withoutComments = css.replace(/\/\*[\s\S]*?\*\//g, "");
  return [...withoutComments.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    .filter(([, , body]) => /font-synthesis:\s*none\s*;/.test(body))
    .flatMap(([, selectors]) => selectors.split(",").map((selector) => selector.trim()));
}

describe("preview font weight", () => {
  // The render never fakes a bold for fonts that only ship a regular file, so the preview must not either.
  it.each([".clip-hook-overlay", ".clip-subtitle-overlay", ".clip-label-overlay", ".anim-sample-text"])(
    "%s never draws a synthetic bold",
    (selector) => {
      expect(selectorsWithoutSynthesis(globalCss)).toContain(selector);
    },
  );
});
