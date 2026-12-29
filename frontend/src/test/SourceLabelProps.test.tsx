import { fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SourceLabelProps } from "../editor/properties/SourceLabelProps";
import { json, makeSourceDoc, renderWithApp } from "./sourceLabelHelpers";

const FONTS = [
  { family: "Poppins", file_url: "/f/p.ttf", fallback: false },
  { family: "Anton", file_url: "/f/a.ttf", fallback: false },
  { family: "Noto Sans KR", file_url: "/f/kr.ttf", fallback: true },
];

function setup(label: Record<string, unknown> = {}, locked = false) {
  const spies = { dispatch: vi.fn(), preview: vi.fn(), commit: vi.fn() };
  renderWithApp(<SourceLabelProps doc={makeSourceDoc(label)} locked={locked} {...spies} />);
  return spies;
}

function slide(name: string, value: string) {
  const slider = screen.getByRole("slider", { name });
  fireEvent.pointerDown(slider);
  fireEvent.change(slider, { target: { value } });
  fireEvent.pointerUp(slider);
}

describe("SourceLabelProps", () => {
  beforeEach(() => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => json({ fonts: FONTS }));
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("changes font, size, color and opacity; a slide is saved once", async () => {
    const { dispatch, preview, commit } = setup();
    fireEvent.click(screen.getByRole("button", { name: "Jenis huruf: Montserrat ExtraBold" }));
    await screen.findByRole("radio", { name: "Anton" });
    expect(screen.queryByRole("radio", { name: "Noto Sans KR" })).toBeNull();
    fireEvent.click(screen.getByRole("radio", { name: "Anton" }));
    expect(dispatch).toHaveBeenCalledWith({ type: "setSourceLabel", patch: { font_family: "Anton" } });

    const size = screen.getByRole("slider", { name: "Ukuran (px)" });
    expect(size).toHaveAttribute("min", "16");
    expect(size).toHaveAttribute("max", "200");
    slide("Ukuran (px)", "80");
    expect(preview).toHaveBeenLastCalledWith({ type: "setSourceLabel", patch: { size: 80 } });
    expect(commit).toHaveBeenCalledTimes(1);

    slide("Kepekatan teks", "50");
    expect(preview).toHaveBeenLastCalledWith({ type: "setSourceLabel", patch: { opacity: 0.5 } });
    fireEvent.change(screen.getByLabelText("Warna teks"), { target: { value: "#ff0000" } });
    expect(preview).toHaveBeenLastCalledWith({ type: "setSourceLabel", patch: { color: "#ff0000" } });
  });

  it("has box and shadow controls without the options the renderer lacks", () => {
    const { dispatch, preview } = setup({ shadow: { enabled: true } });
    expect(screen.queryByRole("combobox", { name: "Lebar" })).toBeNull();
    expect(screen.queryByRole("slider", { name: "Kelembutan" })).toBeNull();
    fireEvent.click(screen.getByRole("checkbox", { name: "Kotak latar" }));
    expect(dispatch).toHaveBeenLastCalledWith({ type: "setSourceLabel", patch: { box: { enabled: false } } });
    const shadow = within(screen.getByRole("group", { name: "Bayangan" }));
    expect(shadow.getByRole("checkbox")).toBeChecked();
    fireEvent.change(shadow.getByRole("slider", { name: "Jarak" }), { target: { value: "9" } });
    expect(preview).toHaveBeenLastCalledWith({ type: "setSourceLabel", patch: { shadow: { distance: 9 } } });
    fireEvent.click(shadow.getByRole("checkbox"));
    expect(dispatch).toHaveBeenLastCalledWith({ type: "setSourceLabel", patch: { shadow: { enabled: false } } });
  });

  it("returns to the automatic place only when the label was moved", () => {
    setup();
    expect(screen.queryByRole("button", { name: "Kembalikan ke posisi otomatis" })).toBeNull();
    const { dispatch } = setup({ x: 0.2, y: null });
    fireEvent.click(screen.getByRole("button", { name: "Kembalikan ke posisi otomatis" }));
    expect(dispatch).toHaveBeenCalledWith({ type: "setSourceLabel", patch: { x: null, y: null } });
  });

  it("does not dispatch when re-picking the active font", async () => {
    const { dispatch } = setup({ font_family: "Anton" });
    fireEvent.click(screen.getByRole("button", { name: "Jenis huruf: Anton" }));
    fireEvent.click(await screen.findByRole("radio", { name: "Anton" }));
    expect(dispatch).not.toHaveBeenCalled();
  });

  it("picks in and out animations while preserving the other side", () => {
    const { dispatch } = setup();
    const inTrigger = screen.getByRole("button", { name: "Animasi masuk label sumber: Tanpa" });
    const outTrigger = screen.getByRole("button", { name: "Animasi keluar label sumber: Tanpa" });
    expect(inTrigger).toHaveAttribute("aria-haspopup", "dialog");
    expect(outTrigger).toHaveAttribute("aria-haspopup", "dialog");

    fireEvent.click(inTrigger);
    const inDialog = screen.getByRole("dialog", { name: "Animasi masuk label sumber" });
    const inRadios = within(inDialog).getAllByRole("radio");
    expect(inRadios).toHaveLength(10);
    expect(within(inDialog).getByRole("radio", { name: "Ngetik" })).toBeInTheDocument();
    fireEvent.click(within(inDialog).getByRole("radio", { name: "Pop" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(dispatch).toHaveBeenLastCalledWith({
      type: "setSourceLabel",
      patch: { animation: { in: "pop", out: "none" } },
    });

    const outView = setup({ animation: { in: "pop", out: "none" } });
    const activeOutButtons = screen.getAllByRole("button", {
      name: "Animasi keluar label sumber: Tanpa",
    });
    fireEvent.click(activeOutButtons[activeOutButtons.length - 1]);
    const outDialog = screen.getByRole("dialog", { name: "Animasi keluar label sumber" });
    expect(within(outDialog).getAllByRole("radio")).toHaveLength(6);
    fireEvent.click(within(outDialog).getByRole("radio", { name: "Pudar" }));
    expect(outView.dispatch).toHaveBeenLastCalledWith({
      type: "setSourceLabel",
      patch: { animation: { in: "pop", out: "fade" } },
    });
  });

  it("is disabled while locked", () => {
    setup({ x: 0.2 }, true);
    for (const role of ["combobox", "slider", "checkbox", "button"]) {
      for (const el of screen.getAllByRole(role)) expect(el).toBeDisabled();
    }
  });
});
