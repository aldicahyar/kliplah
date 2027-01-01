import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { DEFAULT_AUDIO } from "../editor/audio/clipAudio";
import type { EditDoc } from "../editor/doc";
import { NameLabelProps } from "../editor/properties/NameLabelProps";

const DOC: EditDoc = {
  aspect: "9:16",
  hook_text: "Judul",
  hook_marks: [],
  pieces: [],
  subtitles: [],
  layout_segments: [],
  overlays: [],
  effects: [],
  audio: DEFAULT_AUDIO,
  source_label_on: false,
  source_credit_on: false,
  cover: null,
  bumpers: null,
  style: {
    name_label: {
      look: "krem-merah",
      font_family: "Rubik Bold",
      size: 76,
      background: "#FFFFFF",
      color: "#111111",
      accent: "#D7261E",
      x: 0.25,
      y: 0.4,
    },
  },
};

function setup(locked = false, onOpenNames = vi.fn()) {
  const dispatch = vi.fn();
  const preview = vi.fn();
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <NameLabelProps
        doc={DOC}
        locked={locked}
        dispatch={dispatch}
        preview={preview}
        commit={vi.fn()}
        onOpenNames={onOpenNames}
      />
    </QueryClientProvider>,
  );
  return { dispatch, preview, onOpenNames };
}

describe("editor/properties/NameLabelProps", () => {
  it("renders all label controls, toggles transparent background, resets position, and opens name editor", () => {
    const { dispatch, onOpenNames } = setup();
    expect(screen.getByLabelText("Huruf")).toBeInTheDocument();
    expect(screen.getByLabelText("Ukuran")).toHaveValue(76);
    expect(screen.getByLabelText("Warna latar")).toHaveValue("#ffffff");
    expect(screen.getByLabelText("Warna teks")).toHaveValue("#111111");
    expect(screen.getByLabelText("Warna garis")).toHaveValue("#d7261e");

    fireEvent.click(screen.getByRole("checkbox", { name: "Tanpa latar" }));
    expect(dispatch).toHaveBeenCalledWith({
      type: "setStyle",
      path: ["name_label", "background"],
      value: null,
    });

    fireEvent.click(screen.getByRole("button", { name: "Letak otomatis" }));
    expect(dispatch).toHaveBeenLastCalledWith({
      type: "replaceStyle",
      style: {
        ...DOC.style,
        name_label: {
          ...(DOC.style.name_label as Record<string, unknown>),
          x: null,
          y: null,
        },
      },
    });

    fireEvent.click(screen.getByRole("button", { name: "Ubah nama" }));
    expect(onOpenNames).toHaveBeenCalledTimes(1);
  });

  it("disables every control while locked", () => {
    setup(true);
    expect(screen.getByLabelText("Huruf")).toBeDisabled();
    expect(screen.getByLabelText("Ukuran")).toBeDisabled();
    expect(screen.getByRole("checkbox", { name: "Tanpa latar" })).toBeDisabled();
    expect(screen.getByLabelText("Warna teks")).toBeDisabled();
    expect(screen.getByLabelText("Warna garis")).toBeDisabled();
    expect(screen.getByRole("button", { name: "Letak otomatis" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Ubah nama" })).toBeDisabled();
  });
});
