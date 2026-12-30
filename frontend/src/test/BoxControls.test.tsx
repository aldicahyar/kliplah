import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ClipWithStyleOut } from "../api/clips";
import {
  BoxControls,
  type BoxControlKey,
  type BoxStyleValues,
} from "../editor/properties/BoxControls";
import { useEditorDoc } from "../editor/useEditorDoc";
import { NO_COVER, NO_SOURCE_LABEL, soloGroup } from "./clipFixtures";

const DEFAULT_BOX: BoxStyleValues = {
  enabled: false,
  color: "#000000",
  opacity: 0.6,
  padding: 16,
  radius: 12,
  width: "text",
  filled: true,
  outline_width: 4,
};

function renderBox(
  initial: Partial<BoxStyleValues> = {},
  props: { allowWidth?: boolean; locked?: boolean } = {},
) {
  const onPreview = vi.fn();
  const onCommit = vi.fn();
  function Harness() {
    const [box, setBox] = useState<BoxStyleValues>({ ...DEFAULT_BOX, ...initial });
    return (
      <BoxControls
        box={box}
        allowWidth={props.allowWidth ?? true}
        locked={props.locked ?? false}
        onPreview={(key: BoxControlKey, value: unknown) => {
          onPreview(key, value);
          setBox((prev) => ({ ...prev, [key]: value }));
        }}
        onCommit={(key: BoxControlKey, value: unknown) => {
          onCommit(key, value);
          setBox((prev) => ({ ...prev, [key]: value }));
        }}
      />
    );
  }
  render(<Harness />);
  return { onPreview, onCommit };
}

describe("BoxControls", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("box controls hidden until enabled", () => {
    const { onCommit } = renderBox({ enabled: false });
    const checkbox = screen.getByRole("checkbox", { name: "Kotak latar" });
    expect(checkbox).not.toBeChecked();
    expect(screen.queryByLabelText("Warna")).toBeNull();
    expect(screen.queryByRole("slider", { name: "Opasitas" })).toBeNull();
    expect(screen.queryByRole("slider", { name: "Sudut" })).toBeNull();
    expect(screen.queryByRole("slider", { name: "Padding" })).toBeNull();
    expect(screen.queryByRole("combobox", { name: "Lebar" })).toBeNull();
    expect(screen.queryByRole("combobox", { name: "Isi" })).toBeNull();
    expect(screen.queryByRole("slider", { name: "Tebal garis" })).toBeNull();

    fireEvent.click(checkbox);
    expect(onCommit).toHaveBeenCalledWith("enabled", true);
    expect(screen.getByLabelText("Warna")).toBeInTheDocument();
    expect(screen.getByRole("slider", { name: "Opasitas" })).toBeInTheDocument();
    expect(screen.getByRole("slider", { name: "Sudut" })).toBeInTheDocument();
    expect(screen.getByRole("slider", { name: "Padding" })).toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: "Lebar" })).toBeInTheDocument();
    expect(screen.getByRole("option", { name: "Selebar teks" })).toBeInTheDocument();
    expect(screen.getByRole("option", { name: "Selebar layar" })).toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: "Isi" })).toBeInTheDocument();
    expect(screen.getByRole("option", { name: "Penuh" })).toBeInTheDocument();
    expect(screen.getByRole("option", { name: "Garis saja" })).toBeInTheDocument();
  });

  it("width options hidden for label", () => {
    renderBox({ enabled: true }, { allowWidth: false });
    expect(screen.queryByRole("combobox", { name: "Lebar" })).toBeNull();
    expect(screen.getByRole("combobox", { name: "Isi" })).toBeInTheDocument();
  });

  it("outline width shown only for Garis saja", () => {
    renderBox({ enabled: true, filled: true });
    expect(screen.queryByRole("slider", { name: "Tebal garis" })).toBeNull();

    fireEvent.change(screen.getByRole("combobox", { name: "Isi" }), {
      target: { value: "outline" },
    });
    expect(screen.getByRole("slider", { name: "Tebal garis" })).toBeInTheDocument();
  });

  it("locked disables all controls", () => {
    const { onPreview, onCommit } = renderBox({ enabled: true, filled: false }, { locked: true });
    expect(screen.getByRole("checkbox", { name: "Kotak latar" })).toBeDisabled();
    expect(screen.getByLabelText("Warna")).toBeDisabled();
    expect(screen.getByRole("slider", { name: "Opasitas" })).toBeDisabled();
    expect(screen.getByRole("slider", { name: "Sudut" })).toBeDisabled();
    expect(screen.getByRole("slider", { name: "Padding" })).toBeDisabled();
    expect(screen.getByRole("combobox", { name: "Lebar" })).toBeDisabled();
    expect(screen.getByRole("combobox", { name: "Isi" })).toBeDisabled();
    expect(screen.getByRole("slider", { name: "Tebal garis" })).toBeDisabled();

    fireEvent.change(screen.getByRole("slider", { name: "Opasitas" }), { target: { value: "40" } });
    expect(onPreview).not.toHaveBeenCalled();
    expect(onCommit).not.toHaveBeenCalled();
  });

  it("opacity slider drag is one undo entry and one PATCH after debounce", async () => {
    vi.useFakeTimers();
    const baseClip: ClipWithStyleOut = {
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
      layout_segments: [{ start: 0, end: 10, layout: "fit_blur", params: {}, piece_index: 0, user_override: false }],
      auto_layout_segments: null,
      style_override: { subtitle: { box: { ...DEFAULT_BOX, enabled: true, opacity: 0.6 } } },
      style: null,
      overlays: [],
      hook_text: "Hook",
      hook_options: ["Hook"],
      subtitles: [],
      captions: {},
      status: "ready",
      needs_rerender: false,
      output_path: null,
      materials_status: "ready",
      created_at: "2026-12-01T00:00:00Z",
      updated_at: "2026-12-01T00:00:00Z",
      effective_style: {
        font_family: "Montserrat ExtraBold",
        subtitle: { box: { ...DEFAULT_BOX, enabled: true, opacity: 0.6 } },
      },
      materials_stale: false,
      ...NO_SOURCE_LABEL,
      ...NO_COVER,
      group: soloGroup("clip-1", "9:16", "ready"),
    };

    const patchBodies: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn((_url: string, init?: RequestInit) => {
        if (init?.method === "PATCH") {
          patchBodies.push(String(init.body ?? ""));
          const parsed = JSON.parse(String(init.body ?? "{}")) as Record<string, unknown>;
          return Promise.resolve(
            new Response(
              JSON.stringify({ ...baseClip, style_override: parsed.style_override ?? baseClip.style_override }),
              { status: 200, headers: { "Content-Type": "application/json" } },
            ),
          );
        }
        return Promise.resolve(
          new Response(JSON.stringify(baseClip), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          }),
        );
      }),
    );

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    function EditorHarness() {
      const ed = useEditorDoc("clip-1", { language: "id", hasFacecam: false });
      if (!ed.doc) return null;
      const sub = (ed.doc.style.subtitle as Record<string, unknown> | undefined) ?? {};
      const box = (sub.box as BoxStyleValues | undefined) ?? DEFAULT_BOX;
      return (
        <div>
          <BoxControls
            box={box}
            allowWidth={true}
            locked={false}
            onPreview={(key, value) => ed.preview({ type: "setStyle", path: ["subtitle", "box", key], value })}
            onCommit={(key, value) => {
              if (key === "enabled" || key === "width" || key === "filled") {
                ed.dispatch({ type: "setStyle", path: ["subtitle", "box", key], value });
              } else {
                ed.commit();
              }
            }}
          />
          <button type="button" onClick={ed.undo}>
            Urungkan
          </button>
          <span data-testid="opacity-val">{String(box.opacity)}</span>
        </div>
      );
    }

    render(
      <QueryClientProvider client={qc}>
        <EditorHarness />
      </QueryClientProvider>,
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(50);
    });
    const slider = screen.getByRole("slider", { name: "Opasitas" });
    fireEvent.pointerDown(slider);
    fireEvent.change(slider, { target: { value: "50" } });
    fireEvent.change(slider, { target: { value: "40" } });
    fireEvent.change(slider, { target: { value: "30" } });
    fireEvent.pointerUp(slider);

    expect(screen.getByTestId("opacity-val").textContent).toBe("0.3");
    await act(async () => {
      vi.advanceTimersByTime(1000);
      await Promise.resolve();
    });
    expect(patchBodies).toHaveLength(1);
    expect(JSON.parse(patchBodies[0]).style_override.subtitle.box.opacity).toBe(0.3);

    fireEvent.click(screen.getByRole("button", { name: "Urungkan" }));
    expect(screen.getByTestId("opacity-val").textContent).toBe("0.6");
    vi.unstubAllGlobals();
  });
});
