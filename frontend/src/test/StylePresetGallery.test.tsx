import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, within } from "@testing-library/react";
import bundledPresets from "../../../shared/style_presets.json";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { StylePresetGallery } from "../editor/library/StylePresetGallery";
import type { EditAction } from "../editor/doc";
import { applyPresetToStyle } from "../editor/stylePresets";
import { NoticeProvider } from "../components/notice/NoticeProvider";
import { capsule } from "./noticeHarness";

function makePreset(id: string, name: string, wordsPerLine: number, color: string) {
  return {
    id,
    name,
    description: `Gaya ${name}.`,
    style: {
      font_family: "Anton",
      subtitle: {
        color,
        words_per_line: wordsPerLine,
        animation: { mode: "word", type: "pop" },
      },
      hook: { color, animation: { in: "pop", out: "fade" } },
    },
  };
}

const PRESETS = [
  makePreset("satu", "Satu", 1, "#FF0000"),
  makePreset("dua", "Dua", 2, "#00FF00"),
  makePreset("empat", "Empat", 4, "#0000FF"),
];
const DOC_STYLE = applyPresetToStyle({ subtitle: { language_mode: "target" } }, PRESETS[1].style);

function json(data: unknown, status = 200) {
  return Promise.resolve(
    new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } }),
  );
}

function renderGallery(locked = false) {
  const dispatch = vi.fn();
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  function Editor() {
    const [docStyle, setDocStyle] = useState(DOC_STYLE);
    const [isLocked, setIsLocked] = useState(locked);
    const handleDispatch = (action: EditAction, onApplied?: () => void) => {
      dispatch(action);
      onApplied?.();
      if (action.type === "applyStylePreset") {
        setDocStyle((prev) => applyPresetToStyle(prev, action.presetStyle));
      }
    };
    return (
      <QueryClientProvider client={qc}>
        <StylePresetGallery docStyle={docStyle} locked={isLocked} onApplyStyle={handleDispatch} />
        <button type="button" onClick={() => setDocStyle(DOC_STYLE)}>
          Urungkan
        </button>
        <button type="button" onClick={() => setIsLocked((prev) => !prev)}>
          Kunci
        </button>
      </QueryClientProvider>
    );
  }
  render(<Editor />, { wrapper: NoticeProvider });
  return dispatch;
}

const findTile = (name: string) =>
  screen.findByRole("button", { name: `Terapkan preset ${name}: Gaya ${name}.` });

describe("StylePresetGallery", () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn((url: string) => {
      if (url.includes("/api/system/style-presets")) return json({ presets: PRESETS });
      if (url.includes("/api/style-presets")) return json({ presets: [] });
      return json({ fonts: [] });
    });
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("shows one named tile per preset and marks the one in use", async () => {
    renderGallery();
    await findTile("Satu");
    const tiles = within(screen.getByRole("group", { name: "Preset gaya" })).getAllByRole("button");
    expect(tiles.map((t) => t.getAttribute("aria-pressed"))).toEqual(["false", "true", "false"]);
    expect(screen.getByText("Empat")).toBeInTheDocument();
  });

  it("draws the hook and as many caption words as the preset allows", async () => {
    renderGallery();
    expect(await findTile("Satu")).toHaveTextContent(/^JUDUL HOOKIniSatu$/);
    expect(await findTile("Dua")).toHaveTextContent(/^JUDUL HOOKIni contohDua$/);
    expect(await findTile("Empat")).toHaveTextContent(/^JUDUL HOOKIni contoh kata subtitleEmpat$/);
  });

  it("draws the emphasis and shadow of the bundled presets", async () => {
    const wanted = ["kotak-sorot", "kata-besar", "tegas-bayangan"];
    const presets = bundledPresets.filter((p) => wanted.includes(p.id));
    expect(presets.map((p) => p.id)).toEqual(wanted);
    fetchMock.mockImplementation((url: string) => {
      if (url.includes("/api/system/style-presets")) return json({ presets });
      if (url.includes("/api/style-presets")) return json({ presets: [] });
      return json({ fonts: [] });
    });
    renderGallery();
    const tile = async (name: string) =>
      screen.findByRole("button", { name: new RegExp(`^Terapkan preset ${name}:`) });
    const [boxed, big, shadowed] = [
      await tile("Kotak Sorot"), await tile("Kata Besar"), await tile("Tegas Bayangan"),
    ];
    expect(boxed.querySelector("svg path")).toHaveAttribute("fill", "#FFD21F");
    expect(big.querySelector('[data-word-index="1"]')).toHaveStyle({ fontSize: "1.4em" });
    expect(big.querySelectorAll("[data-text-shadow]")).toHaveLength(1);
    expect(shadowed.querySelectorAll("[data-text-shadow]")).toHaveLength(2);
  });

  it("bundled gallery has 27 presets and draws v19c glow, soft shadow, and second fonts", async () => {
    expect(bundledPresets).toHaveLength(27);
    const wanted = ["neon-hijau", "neon-biru", "elegan", "komik", "ceria"];
    const presets = bundledPresets.filter((p) => wanted.includes(p.id));
    expect(presets.map((p) => p.id)).toEqual(wanted);
    fetchMock.mockImplementation((url: string) => {
      if (url.includes("/api/system/style-presets")) return json({ presets });
      if (url.includes("/api/style-presets")) return json({ presets: [] });
      return json({ fonts: [] });
    });
    renderGallery();
    const tile = async (name: string) =>
      screen.findByRole("button", { name: new RegExp(`^Terapkan preset ${name}:`) });
    const [green, blue, elegant, comic, cheerful] = await Promise.all([
      tile("Neon Hijau"),
      tile("Neon Biru"),
      tile("Elegan"),
      tile("Komik"),
      tile("Ceria"),
    ]);
    expect(green.querySelectorAll("[data-text-copy='glow']")).toHaveLength(2);
    expect(blue.querySelectorAll("[data-text-copy='glow']")).toHaveLength(2);
    expect(elegant.querySelectorAll("[data-text-copy='shade']")).toHaveLength(2);
    expect(elegant.querySelector<HTMLElement>("[data-word-index='2']")?.style.fontFamily).toBe(
      "DM Serif Display Italic",
    );
    expect(comic.querySelector("[data-word-index='2']")).toHaveStyle({ fontSize: "1.2em" });
    expect(cheerful.querySelector<HTMLElement>("[data-word-index='2']")?.style.fontFamily).toBe(
      "Caveat Brush",
    );
  });

  it("applies a preset with one action and reports it", async () => {
    const dispatch = renderGallery();
    fireEvent.click(await findTile("Satu"));
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(dispatch).toHaveBeenCalledWith({ type: "applyStylePreset", presetStyle: PRESETS[0].style });
    expect(capsule()).toHaveTextContent('Preset "Satu" diterapkan.');
  });

  it("reports once in the capsule and keeps no message in the gallery", async () => {
    renderGallery();
    fireEvent.click(await findTile("Satu"));
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    expect(capsule()).toHaveTextContent('Preset "Satu" diterapkan.');
  });

  it("a tile locked under the pointer stops and stays still after unlocking", async () => {
    const request = vi.spyOn(window, "requestAnimationFrame").mockReturnValue(42);
    const stop = vi.spyOn(window, "cancelAnimationFrame");
    renderGallery();
    fireEvent.mouseEnter(await findTile("Satu"));
    const lock = screen.getByRole("button", { name: "Kunci" });
    fireEvent.click(lock);
    expect(stop).toHaveBeenCalledWith(42);
    request.mockClear();
    fireEvent.click(lock);
    expect(request).not.toHaveBeenCalled();
  });

  it("does nothing while the clip is locked", async () => {
    const dispatch = renderGallery(true);
    const tile = await findTile("Satu");
    expect(tile).toBeDisabled();
    fireEvent.click(tile);
    expect(dispatch).not.toHaveBeenCalled();
  });

  it("shows loading, then an error when the list cannot be read", async () => {
    fetchMock.mockImplementation((url: string) => {
      if (url.includes("/api/system/style-presets")) return json({ detail: "x" }, 500);
      if (url.includes("/api/style-presets")) return json({ presets: [] });
      return json({ fonts: [] });
    });
    renderGallery();
    expect(screen.getByText("Memuat preset...")).toBeInTheDocument();
    expect(await screen.findByRole("alert")).toHaveTextContent("Preset gaya gagal dimuat.");
  });

  it("moves only the tile under the pointer and stops when the pointer leaves", async () => {
    const request = vi.spyOn(window, "requestAnimationFrame").mockReturnValue(42);
    const stop = vi.spyOn(window, "cancelAnimationFrame");
    renderGallery();
    const tile = await findTile("Satu");
    expect(request).not.toHaveBeenCalled();
    fireEvent.mouseEnter(tile);
    expect(request).toHaveBeenCalledTimes(1);
    fireEvent.mouseLeave(tile);
    expect(stop).toHaveBeenCalledWith(42);
  });

  it("never starts the clock under reduced motion", async () => {
    vi.stubGlobal("matchMedia", () => ({
      matches: true,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }));
    const request = vi.spyOn(window, "requestAnimationFrame");
    renderGallery();
    fireEvent.mouseEnter(await findTile("Satu"));
    expect(request).not.toHaveBeenCalled();
  });

  it("preset tile draws rounded box", async () => {
    const pilPreset = {
      id: "pil-hitam",
      name: "Pil Hitam",
      description: "Gaya Pil Hitam.",
      style: {
        font_family: "Rubik Bold",
        subtitle: {
          mode: "line",
          color: "#FFFFFF",
          outline_width: 0,
          words_per_line: 3,
          box: { enabled: true, color: "#000000", opacity: 1.0, padding: 16, radius: 60 },
          animation: { mode: "word", type: "rise" },
        },
        hook: {
          color: "#FFFFFF",
          outline_width: 0,
          box: { enabled: true, color: "#000000", opacity: 1.0, padding: 16, radius: 60 },
          animation: { in: "rise", out: "fade" },
        },
      },
    };
    fetchMock.mockImplementation((url: string) => {
      if (url.includes("/api/system/style-presets")) return json({ presets: [pilPreset] });
      if (url.includes("/api/style-presets")) return json({ presets: [] });
      return json({ fonts: [] });
    });
    renderGallery();
    const tile = await screen.findByRole("button", {
      name: "Terapkan preset Pil Hitam: Gaya Pil Hitam.",
    });
    const paths = tile.querySelectorAll("svg.editor-text-box-layer path");
    expect(paths.length).toBeGreaterThanOrEqual(2);
    expect(paths[0].getAttribute("d")).toContain("C ");
  });
});
