import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { StylePresetGallery } from "../editor/library/StylePresetGallery";
import * as fontLoader from "../lib/fontLoader";
import { usePreviewFonts } from "../lib/usePreviewFonts";

const FONTS = [
  { family: "Montserrat ExtraBold", file: "Montserrat-ExtraBold.ttf", file_url: "/api/system/fonts/Montserrat-ExtraBold.ttf" },
  { family: "Lilita One", file: "LilitaOne-Regular.ttf", file_url: "/api/system/fonts/LilitaOne-Regular.ttf" },
  { family: "Caveat Brush", file: "CaveatBrush-Regular.ttf", file_url: "/api/system/fonts/CaveatBrush-Regular.ttf" },
];

function json(body: unknown): Promise<Response> {
  return Promise.resolve(
    new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } }),
  );
}

function Probe({ families }: { families: ReadonlyArray<string | null> }) {
  usePreviewFonts(families);
  return null;
}

describe("usePreviewFonts", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("loads main and second font once each", async () => {
    const spy = vi.spyOn(fontLoader, "ensureFontLoaded").mockResolvedValue(undefined);
    vi.stubGlobal("fetch", vi.fn(() => json({ fonts: FONTS })));
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { rerender } = render(
      <QueryClientProvider client={qc}>
        <Probe families={["Montserrat ExtraBold", "Lilita One", "Lilita One", null]} />
      </QueryClientProvider>,
    );
    await waitFor(() => expect(spy).toHaveBeenCalledTimes(2));
    expect(spy).toHaveBeenCalledWith("Montserrat ExtraBold", "/api/system/fonts/Montserrat-ExtraBold.ttf");
    expect(spy).toHaveBeenCalledWith("Lilita One", "/api/system/fonts/LilitaOne-Regular.ttf");

    rerender(
      <QueryClientProvider client={qc}>
        <Probe families={["Montserrat ExtraBold", "Lilita One"]} />
      </QueryClientProvider>,
    );
    expect(spy).toHaveBeenCalledTimes(2);
  });

  it("gallery loads second fonts of presets", async () => {
    const spy = vi.spyOn(fontLoader, "ensureFontLoaded").mockResolvedValue(undefined);
    const presets = [
      {
        id: "ceria",
        name: "Ceria",
        description: "Uji.",
        style: {
          font_family: "Lilita One",
          subtitle: {
            mode: "highlight_word",
            highlight_font: "Caveat Brush",
            animation: { mode: "active", type: "pop" },
          },
          hook: {},
        },
      },
    ];
    vi.stubGlobal(
      "fetch",
      vi.fn((url: string) => {
        if (url.includes("/api/system/style-presets")) return json({ presets });
        if (url.includes("/api/style-presets")) return json({ presets: [] });
        return json({ fonts: FONTS });
      }),
    );
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <StylePresetGallery docStyle={{}} locked={false} onApplyStyle={vi.fn()} />
      </QueryClientProvider>,
    );
    await screen.findByRole("button", { name: /^Terapkan preset Ceria:/ });
    await waitFor(() => {
      expect(spy).toHaveBeenCalledWith("Lilita One", "/api/system/fonts/LilitaOne-Regular.ttf");
      expect(spy).toHaveBeenCalledWith("Caveat Brush", "/api/system/fonts/CaveatBrush-Regular.ttf");
    });
  });

  it("gallery loads main and second fonts of user presets", async () => {
    const spy = vi.spyOn(fontLoader, "ensureFontLoaded").mockResolvedValue(undefined);
    const userPresets = [
      {
        id: "u1",
        name: "Buatan",
        style: {
          font_family: "Lilita One",
          subtitle: {
            mode: "highlight_word",
            highlight_font: "Caveat Brush",
            animation: { mode: "active", type: "pop" },
          },
          hook: {},
        },
        problem: null,
        created_at: "2026-12-27T00:00:00Z",
        updated_at: "2026-12-27T00:00:00Z",
      },
    ];
    vi.stubGlobal(
      "fetch",
      vi.fn((url: string) => {
        if (url.includes("/api/system/style-presets")) return json({ presets: [] });
        if (url.includes("/api/style-presets")) return json({ presets: userPresets });
        return json({ fonts: FONTS });
      }),
    );
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <StylePresetGallery docStyle={{}} locked={false} onApplyStyle={vi.fn()} />
      </QueryClientProvider>,
    );
    await screen.findByRole("button", { name: "Terapkan preset Buatan: Preset buatan sendiri." });
    await waitFor(() => {
      expect(spy).toHaveBeenCalledWith("Lilita One", "/api/system/fonts/LilitaOne-Regular.ttf");
      expect(spy).toHaveBeenCalledWith("Caveat Brush", "/api/system/fonts/CaveatBrush-Regular.ttf");
    });
  });
});
