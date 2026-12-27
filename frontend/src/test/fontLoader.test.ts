import { afterEach, describe, expect, it, vi } from "vitest";

describe("fontLoader", () => {
  const originalFonts = Object.getOwnPropertyDescriptor(document, "fonts");

  afterEach(() => {
    vi.unstubAllGlobals();
    if (originalFonts) {
      Object.defineProperty(document, "fonts", originalFonts);
    } else {
      Reflect.deleteProperty(document, "fonts");
    }
    vi.resetModules();
  });

  it("builds win-metric descriptors and passes them to FontFace", async () => {
    const add = vi.fn();
    Object.defineProperty(document, "fonts", { value: { add }, configurable: true });
    const ctorArgs: unknown[][] = [];

    class MockFontFace {
      family: string;
      source: string;
      descriptors?: FontFaceDescriptors;
      constructor(family: string, source: string, descriptors?: FontFaceDescriptors) {
        ctorArgs.push([family, source, descriptors]);
        this.family = family;
        this.source = source;
        this.descriptors = descriptors;
      }
      load() {
        return Promise.resolve(this);
      }
    }

    vi.stubGlobal("FontFace", MockFontFace);
    const { ensureFontLoaded, fontFaceDescriptors } = await import("../lib/fontLoader");

    expect(fontFaceDescriptors("Bangers")).toEqual({
      ascentOverride: "140.1%",
      descentOverride: "35.6%",
      lineGapOverride: "0%",
    });
    expect(fontFaceDescriptors("Unknown Font")).toEqual({});

    await ensureFontLoaded("Bangers", "/api/system/fonts/Bangers-Regular.ttf");
    expect(ctorArgs).toEqual([
      [
        "Bangers",
        "url(/api/system/fonts/Bangers-Regular.ttf)",
        {
          ascentOverride: "140.1%",
          descentOverride: "35.6%",
          lineGapOverride: "0%",
        },
      ],
    ]);
    expect(add).toHaveBeenCalledTimes(1);
  });
});
