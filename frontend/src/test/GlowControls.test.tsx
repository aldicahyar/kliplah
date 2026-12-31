import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ClipWithStyleOut } from "../api/clips";
import { StyleLibrary } from "../editor/library/StyleLibrary";
import { HookProps } from "../editor/properties/HookProps";
import { useEditorDoc } from "../editor/useEditorDoc";
import { NO_COVER, NO_SOURCE_LABEL, soloGroup } from "./clipFixtures";
import { keywordControls } from "./keywordControls";

type StyleRecord = Record<string, unknown>;

const FONTS = [
  { family: "Montserrat ExtraBold", file: "Montserrat-ExtraBold.ttf", file_url: "/api/system/fonts/Montserrat-ExtraBold.ttf", fallback: false },
  { family: "Lilita One", file: "LilitaOne-Regular.ttf", file_url: "/api/system/fonts/LilitaOne-Regular.ttf", fallback: false },
  { family: "Bangers", file: "Bangers-Regular.ttf", file_url: "/api/system/fonts/Bangers-Regular.ttf", fallback: false },
];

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

function Harness({ panel, locked }: { panel: "subtitle" | "hook"; locked: boolean }) {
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

async function renderPanel(style: StyleRecord, panel: "subtitle" | "hook" = "subtitle", locked = false) {
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string) => {
      const target = String(url);
      if (target.includes("/clips/")) return json(clipWithStyle(style));
      if (target.includes("/system/fonts")) return json({ fonts: FONTS });
      return json([]);
    }),
  );
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <Harness panel={panel} locked={locked} />
    </QueryClientProvider>,
  );
  await act(async () => {
    await vi.advanceTimersByTimeAsync(50);
  });
}

function docStyle(): Record<string, Record<string, unknown>> {
  return JSON.parse(screen.getByRole("status").textContent ?? "{}");
}

describe("glow and softness controls (V19c Task 9)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it.each(["subtitle", "hook"] as const)("glow controls on subtitle and hook: %s", async (panel) => {
    await renderPanel({ subtitle: { mode: "highlight_word" } }, panel);
    const group = within(screen.getByRole("group", { name: "Glow" }));
    expect(group.queryByRole("slider")).toBeNull();
    fireEvent.click(group.getByRole("checkbox", { name: "Glow" }));
    expect(docStyle()[panel].glow).toEqual({ enabled: true });

    const color = group.getByLabelText("Warna");
    expect(color).toHaveValue("#00b7ff");
    fireEvent.change(color, { target: { value: "#5bd600" } });
    fireEvent.blur(color);

    const strength = group.getByRole("slider", { name: "Kekuatan" });
    expect(strength).toHaveValue("100");
    expect(strength).toHaveAttribute("step", "5");
    fireEvent.pointerDown(strength);
    fireEvent.change(strength, { target: { value: "80" } });
    fireEvent.pointerUp(strength);

    const size = group.getByRole("slider", { name: "Ukuran" });
    expect(size).toHaveValue("12");
    expect(size).toHaveAttribute("min", "4");
    expect(size).toHaveAttribute("max", "24");
    fireEvent.pointerDown(size);
    fireEvent.change(size, { target: { value: "16" } });
    fireEvent.pointerUp(size);

    expect(docStyle()[panel].glow).toEqual({
      enabled: true,
      color: "#5bd600",
      strength: 0.8,
      size: 16,
    });
  });

  it("glow slider drag is one undo entry", async () => {
    await renderPanel({ subtitle: { glow: { enabled: true } } });
    const group = within(screen.getByRole("group", { name: "Glow" }));
    const size = group.getByRole("slider", { name: "Ukuran" });
    fireEvent.pointerDown(size);
    for (const value of ["14", "18", "22"]) fireEvent.change(size, { target: { value } });
    fireEvent.pointerUp(size);
    expect(docStyle().subtitle.glow).toEqual({ enabled: true, size: 22 });
    fireEvent.click(screen.getByRole("button", { name: "Urungkan" }));
    expect(docStyle().subtitle.glow).toEqual({ enabled: true });
  });

  it("softness slider writes shadow.softness", async () => {
    await renderPanel({ subtitle: { shadow: { enabled: true } } });
    const group = within(screen.getByRole("group", { name: "Bayangan" }));
    const sliders = group.getAllByRole("slider").map((el) => el.getAttribute("aria-label"));
    expect(sliders).toEqual(["Opasitas", "Jarak", "Kelembutan"]);
    const softness = group.getByRole("slider", { name: "Kelembutan" });
    expect(softness).toHaveValue("0");
    expect(softness).toHaveAttribute("min", "0");
    expect(softness).toHaveAttribute("max", "20");
    fireEvent.pointerDown(softness);
    fireEvent.change(softness, { target: { value: "10" } });
    fireEvent.pointerUp(softness);
    expect(docStyle().subtitle.shadow).toEqual({ enabled: true, softness: 10 });
  });

  it("locked disables glow, softness and second font", async () => {
    await renderPanel(
      {
        font_family: "Montserrat ExtraBold",
        subtitle: {
          mode: "highlight_word",
          animation: { mode: "none", type: "pop" },
          shadow: { enabled: true, softness: 8 },
          glow: { enabled: true, size: 12 },
        },
      },
      "subtitle",
      true,
    );
    const glowGroup = within(screen.getByRole("group", { name: "Glow" }));
    for (const el of [glowGroup.getByRole("checkbox"), glowGroup.getByLabelText("Warna"), ...glowGroup.getAllByRole("slider")]) {
      expect(el).toBeDisabled();
    }
    const shadowGroup = within(screen.getByRole("group", { name: "Bayangan" }));
    expect(shadowGroup.getByRole("slider", { name: "Kelembutan" })).toBeDisabled();
    expect(screen.getByRole("button", { name: /^Huruf kata aktif:/ })).toBeDisabled();
  });
});
