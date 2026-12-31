import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ClipWithStyleOut } from "../api/clips";
import { StyleLibrary } from "../editor/library/StyleLibrary";
import { HookProps } from "../editor/properties/HookProps";
import { useEditorDoc } from "../editor/useEditorDoc";
import { NO_COVER, NO_SOURCE_LABEL, soloGroup } from "./clipFixtures";
import { keywordControls } from "./keywordControls";

const HINT = "Hanya untuk subtitel tanpa animasi atau Kata aktif (pop, bounce, zoom, rise, wiggle).";
const ACTIVE_COLOR = "Warna kata aktif";
const SCALE_SLIDER = { name: "Skala kata aktif" };

type StyleRecord = Record<string, unknown>;

function clipWithStyle(style: StyleRecord): ClipWithStyleOut {
  return {
    id: "clip-1",
    project_id: "proj-1",
    kind: "short",
    aspect: "9:16",
    origin: "auto",
    rank: 1,
    score: 90,
    llm_score: 90,
    heatmap_bonus: 0,
    signal_bonus: 0,
    category: "insight",
    reason: "Bagus",
    pieces: [{ project_id: "proj-1", start: 0, end: 10 }],
    layout_segments: [],
    auto_layout_segments: null,
    style_override: style,
    style: null,
    overlays: [],
    hook_text: "Hook",
    hook_options: [],
    subtitles: [],
    captions: {},
    status: "ready",
    needs_rerender: false,
    output_path: null,
    materials_status: "ready",
    created_at: "2026-12-01T00:00:00Z",
    updated_at: "2026-12-01T00:00:00Z",
    effective_style: style,
    materials_stale: false,
    ...NO_SOURCE_LABEL,
    ...NO_COVER,
    group: soloGroup("clip-1", "9:16", "ready"),
  };
}

function json(body: unknown): Promise<Response> {
  return Promise.resolve(
    new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } }),
  );
}

function PanelHarness({ panel, locked }: { panel: "subtitle" | "hook"; locked: boolean }) {
  const ed = useEditorDoc("clip-1", { language: "id", hasFacecam: false });
  if (!ed.doc) return null;
  const shared = {
    doc: ed.doc,
    language: "id",
    locked,
    dispatch: ed.dispatch,
    preview: ed.preview,
    commit: ed.commit,
  };
  return (
    <>
      {panel === "subtitle" ? (
        <StyleLibrary ctx={ed.ctx} keywords={keywordControls(shared.dispatch)} {...shared} clipId="clip-1" sampleLine={null} projectStyle={{}} />
      ) : (
        <HookProps keywords={keywordControls(shared.dispatch)} titleLanguage="id" {...shared} hookOptions={[]} />
      )}
      <button type="button" onClick={ed.undo}>
        Urungkan
      </button>
      <output>{JSON.stringify(ed.doc.style)}</output>
    </>
  );
}

async function renderPanel(
  style: StyleRecord,
  panel: "subtitle" | "hook" = "subtitle",
  locked = false,
  subtitles: ClipWithStyleOut["subtitles"] = [],
) {
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string) => {
      const target = String(url);
      if (target.includes("/clips/")) return json({ ...clipWithStyle(style), subtitles });
      if (target.includes("/system/fonts")) {
        return json({
          fonts: [
            { family: "Montserrat ExtraBold", file: "Montserrat-ExtraBold.ttf", file_url: "/f/m", fallback: false },
            { family: "Lilita One", file: "LilitaOne-Regular.ttf", file_url: "/f/l", fallback: false },
            { family: "Noto Sans JP", file: "NotoSansJP-Bold.ttf", file_url: "/f/j", fallback: true },
          ],
        });
      }
      return json([]);
    }),
  );
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <PanelHarness panel={panel} locked={locked} />
    </QueryClientProvider>,
  );
  await act(async () => {
    await vi.advanceTimersByTimeAsync(50);
  });
}

function docStyle(): Record<string, Record<string, unknown>> {
  return JSON.parse(screen.getByRole("status").textContent ?? "{}");
}

const highlightWord = (patch: StyleRecord = {}): StyleRecord => ({
  subtitle: { mode: "highlight_word", animation: { mode: "none", type: "pop" }, ...patch },
});

describe("emphasis and shadow controls", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("names the keyword and goes up to 240% in keyword mode, whatever the animation", async () => {
    await renderPanel({
      subtitle: { mode: "keyword", highlight_scale: 2.4, animation: { mode: "word", type: "fade" } },
    });
    const group = within(screen.getByRole("group", { name: "Penekanan kata kunci" }));
    expect(group.getByLabelText("Warna kata kunci")).toBeEnabled();
    expect(group.getByRole("slider", { name: "Ukuran kata kunci" })).toHaveAttribute("max", "240");
    expect(group.getByRole("slider", { name: "Ukuran kata kunci" })).toHaveValue("240");
    expect(group.getByRole("checkbox", { name: "Kotak kata kunci" })).toBeInTheDocument();
    expect(group.getByRole("button", { name: /Huruf kata kunci/ })).toBeEnabled();
    expect(screen.queryByText(HINT)).toBeNull();
  });

  it("turning on several box colors is one undo step, and they need the box itself", async () => {
    await renderPanel({ subtitle: { mode: "keyword" } });
    expect(screen.queryByRole("checkbox", { name: "Ganti warna tiap kata kunci" })).toBeNull();
    fireEvent.click(screen.getByRole("checkbox", { name: "Kotak kata kunci" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Ganti warna tiap kata kunci" }));
    expect(docStyle().subtitle.highlight_box).toEqual({
      enabled: true, colors: ["#FFD21F", "#FF8FC7", "#8FD3FF"],
    });
    fireEvent.click(screen.getByRole("button", { name: "Urungkan" }));
    expect(docStyle().subtitle.highlight_box).toEqual({ enabled: true });
  });

  it("shows a size left over from keyword mode at the limit of the spoken word", async () => {
    await renderPanel(highlightWord({ highlight_scale: 2.4 }));
    expect(screen.getByRole("slider", SCALE_SLIDER)).toHaveValue("160");
  });

  it("emphasis controls disabled with hint in Per kata mode", async () => {
    await renderPanel(
      highlightWord({ animation: { mode: "word", type: "pop" }, highlight_box: { enabled: true } }),
    );
    expect(screen.getByText(HINT)).toBeInTheDocument();
    expect(screen.getByRole("slider", SCALE_SLIDER)).toBeDisabled();
    expect(screen.getByRole("slider", SCALE_SLIDER)).toHaveAccessibleDescription(HINT);
    const group = within(screen.getByRole("group", { name: "Penekanan kata aktif" }));
    expect(group.getByRole("checkbox", { name: "Kotak sorot" })).toBeDisabled();
    expect(group.getByRole("slider", { name: "Opasitas" })).toBeDisabled();
  });

  it("emphasis controls enabled without hint in a supported mode, hidden in line mode", async () => {
    await renderPanel(highlightWord({ animation: { mode: "active", type: "bounce" } }));
    expect(screen.getByRole("slider", SCALE_SLIDER)).toBeEnabled();
    expect(screen.queryByText(HINT)).toBeNull();
    cleanup();
    await renderPanel({ subtitle: { mode: "line" } });
    expect(screen.queryByRole("slider", SCALE_SLIDER)).toBeNull();
    expect(screen.queryByRole("checkbox", { name: "Kotak sorot" })).toBeNull();
  });

  it("scale slider drag is one undo entry", async () => {
    await renderPanel(highlightWord());
    const slider = screen.getByRole("slider", SCALE_SLIDER);
    expect(slider).toHaveAttribute("min", "100");
    expect(slider).toHaveAttribute("max", "160");
    fireEvent.pointerDown(slider);
    for (const value of ["110", "125", "140"]) fireEvent.change(slider, { target: { value } });
    fireEvent.pointerUp(slider);
    expect(docStyle().subtitle.highlight_scale).toBe(1.4);
    fireEvent.click(screen.getByRole("button", { name: "Urungkan" }));
    expect(docStyle().subtitle.highlight_scale).toBeUndefined();
  });

  it("highlight box has its own defaults and no width or fill choice", async () => {
    await renderPanel(highlightWord());
    fireEvent.click(screen.getByRole("checkbox", { name: "Kotak sorot" }));
    expect(docStyle().subtitle.highlight_box).toEqual({ enabled: true });
    const group = within(screen.getByRole("group", { name: "Penekanan kata aktif" }));
    expect(group.getByLabelText("Warna")).toHaveValue("#ffd21f");
    expect(group.getByRole("slider", { name: "Opasitas" })).toHaveValue("100");
    expect(group.getByRole("slider", { name: "Sudut" })).toHaveValue("12");
    expect(group.getByRole("slider", { name: "Padding" })).toHaveValue("10");
    expect(group.queryByLabelText("Lebar")).toBeNull();
    expect(group.queryByLabelText("Isi")).toBeNull();
  });

  it("active word color is one undo entry and stays usable without emphasis support", async () => {
    await renderPanel(highlightWord({ animation: { mode: "word", type: "pop" } }));
    const color = screen.getByLabelText(ACTIVE_COLOR);
    expect(color).toBeEnabled();
    expect(color).toHaveValue("#ffe14d");
    for (const value of ["#112233", "#1c1d14"]) fireEvent.change(color, { target: { value } });
    fireEvent.blur(color);
    expect(docStyle().subtitle.highlight_color).toBe("#1c1d14");
    fireEvent.click(screen.getByRole("button", { name: "Urungkan" }));
    expect(docStyle().subtitle.highlight_color).toBeUndefined();
  });

  it("active word color shows only where the render uses it, and follows the lock", async () => {
    await renderPanel({ subtitle: { mode: "line", highlight_color: "#00ff00", animation: { mode: "active", type: "sweep" } } });
    expect(screen.getByLabelText(ACTIVE_COLOR)).toHaveValue("#00ff00");
    expect(screen.queryByRole("slider", SCALE_SLIDER)).toBeNull();
    cleanup();
    await renderPanel({ subtitle: { mode: "line" } });
    expect(screen.queryByLabelText(ACTIVE_COLOR)).toBeNull();
    cleanup();
    await renderPanel(highlightWord(), "subtitle", true);
    expect(screen.getByLabelText(ACTIVE_COLOR)).toBeDisabled();
  });

  it.each(["subtitle", "hook"] as const)("shadow controls on hook and subtitle: %s", async (panel) => {
    await renderPanel(highlightWord(), panel);
    const group = within(screen.getByRole("group", { name: "Bayangan" }));
    expect(group.queryByRole("slider")).toBeNull();
    fireEvent.click(group.getByRole("checkbox", { name: "Bayangan" }));
    expect(docStyle()[panel].shadow).toEqual({ enabled: true });

    const distance = group.getByRole("slider", { name: "Jarak" });
    expect(distance).toHaveValue("6");
    expect(distance).toHaveAttribute("max", "20");
    fireEvent.pointerDown(distance);
    for (const value of ["9", "12"]) fireEvent.change(distance, { target: { value } });
    fireEvent.pointerUp(distance);
    const opacity = group.getByRole("slider", { name: "Opasitas" });
    expect(opacity).toHaveValue("60");
    fireEvent.pointerDown(opacity);
    fireEvent.change(opacity, { target: { value: "80" } });
    fireEvent.pointerUp(opacity);
    fireEvent.change(group.getByLabelText("Warna"), { target: { value: "#102030" } });
    fireEvent.blur(group.getByLabelText("Warna"));
    expect(docStyle()[panel].shadow).toEqual({
      enabled: true, distance: 12, opacity: 0.8, color: "#102030",
    });

    fireEvent.click(screen.getByRole("button", { name: "Urungkan" }));
    fireEvent.click(screen.getByRole("button", { name: "Urungkan" }));
    fireEvent.click(screen.getByRole("button", { name: "Urungkan" }));
    expect(docStyle()[panel].shadow).toEqual({ enabled: true });
  });

  it("locked disables emphasis and shadow", async () => {
    const shadow = { enabled: true };
    await renderPanel(
      { ...highlightWord({ highlight_box: { enabled: true }, shadow }), hook: { shadow } }, "subtitle", true,
    );
    for (const name of ["Penekanan kata aktif", "Bayangan"]) {
      const group = within(screen.getByRole("group", { name }));
      [...group.getAllByRole("slider"), ...group.getAllByRole("checkbox"), group.getByLabelText("Warna")].forEach(
        (control) => expect(control).toBeDisabled(),
      );
    }
    expect(screen.queryByText(HINT)).toBeNull();
    cleanup();
    await renderPanel({ hook: { shadow } }, "hook", true);
    const group = within(screen.getByRole("group", { name: "Bayangan" }));
    expect(group.getByRole("checkbox")).toBeDisabled();
    expect(group.getByRole("slider", { name: "Jarak" })).toBeDisabled();
  });

  it("second font picker writes highlight_font and null", async () => {
    await renderPanel({ font_family: "Montserrat ExtraBold", ...highlightWord() });
    const trigger = screen.getByRole("button", { name: "Huruf kata aktif: Sama dengan huruf utama" });
    fireEvent.click(trigger);
    const radios = screen.getAllByRole("radio");
    expect(radios).toHaveLength(2);
    const sameTile = screen.getByRole("radio", { name: "Sama dengan huruf utama" });
    const activeTile = screen.getByRole("radio", { name: "Lilita One" });
    expect(sameTile.querySelector(".font-picker-keyword")).not.toHaveClass("is-highlight");
    expect(activeTile.querySelector(".font-picker-keyword")).toHaveClass("is-highlight");
    fireEvent.click(activeTile);
    expect(docStyle().subtitle.highlight_font).toBe("Lilita One");
    fireEvent.click(screen.getByRole("button", { name: "Urungkan" }));
    expect(docStyle().subtitle.highlight_font).toBeUndefined();
    fireEvent.click(screen.getByRole("button", { name: "Huruf kata aktif: Sama dengan huruf utama" }));
    fireEvent.click(screen.getByRole("radio", { name: "Lilita One" }));
    fireEvent.click(screen.getByRole("button", { name: "Huruf kata aktif: Lilita One" }));
    fireEvent.click(screen.getByRole("radio", { name: "Sama dengan huruf utama" }));
    expect(docStyle().subtitle.highlight_font).toBeNull();
  });

  it("treats highlight_font equal to mainFont as same as main font", async () => {
    await renderPanel({
      font_family: "Montserrat ExtraBold",
      ...highlightWord({ highlight_font: "Montserrat ExtraBold" }),
    });
    expect(
      screen.getByRole("button", { name: "Huruf kata aktif: Sama dengan huruf utama" }),
    ).toBeInTheDocument();
  });

  it("second font disabled with hint in Per kata mode", async () => {
    await renderPanel(highlightWord({ animation: { mode: "word", type: "pop" } }));
    const trigger = screen.getByRole("button", { name: /^Huruf kata aktif:/ });
    expect(trigger).toBeDisabled();
    expect(trigger).toHaveAccessibleDescription(HINT);
  });

  it("active color shown when only one line sweeps", async () => {
    await renderPanel(
      { subtitle: { mode: "line", animation: { mode: "none", type: "pop" } } },
      "subtitle",
      false,
      [
        {
          id: 1,
          start: 0,
          end: 2,
          text: "satu dua",
          edited: false,
          words: [],
          animation: { mode: "active", type: "sweep" },
        },
      ],
    );
    expect(screen.getByLabelText(ACTIVE_COLOR)).toBeEnabled();
    expect(screen.queryByRole("slider", SCALE_SLIDER)).toBeNull();
  });

  it("switches from line mode to highlight_word mode without changing hook order", async () => {
    await renderPanel({ subtitle: { mode: "line", animation: { mode: "none", type: "pop" } } });
    expect(screen.queryByRole("button", { name: /^Huruf kata aktif:/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Mode subtitel: Per baris" }));
    fireEvent.click(screen.getByRole("radio", { name: "Sorot kata" }));
    expect(screen.getByRole("button", { name: "Huruf kata aktif: Sama dengan huruf utama" })).toBeEnabled();
  });
});
