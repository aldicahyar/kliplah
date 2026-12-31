import { fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CoverPreview } from "../api/cover";
import {
  COVER, FRAME_BASE, PREVIEW, advance, button, coverBase, coverServer, openPanel, press, queryButton,
} from "./coverHelpers";

const slider = (name: string) => screen.getByRole("slider", { name });
const toggle = (name: string) => screen.getByRole("checkbox", { name });
const slide = (name: string, ...values: number[]) => {
  fireEvent.pointerDown(slider(name));
  for (const value of values) fireEvent.change(slider(name), { target: { value } });
  fireEvent.pointerUp(slider(name));
};
const preview = (changes: Partial<CoverPreview>) => ({ ...PREVIEW, ...changes });

beforeEach(() => {
  vi.useFakeTimers();
  coverServer();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("placing the picture", () => {
  it("starts from the automatic place and one slide fills only its own direction, in one step", async () => {
    const { log } = await openPanel();
    expect(slider("Kiri-kanan")).toHaveValue("40");
    expect(slider("Atas-bawah")).toHaveValue("70");
    slide("Kiri-kanan", 45, 50, 55);
    expect(log).toMatchObject({ steps: 1, cover: { base: { ...FRAME_BASE, x: 0.55 } } });
    expect(coverBase(log.cover)?.focus_y ?? null).toBeNull();
    expect(slider("Kiri-kanan")).toHaveValue("55");
    slide("Atas-bawah", 10);
    expect(log).toMatchObject({ steps: 2, cover: { base: { x: 0.55, focus_y: 0.1 } } });
  });

  it("zooms from 1 to 3", async () => {
    const { log } = await openPanel();
    expect(slider("Zoom")).toHaveAttribute("min", "1");
    expect(slider("Zoom")).toHaveAttribute("max", "3");
    slide("Zoom", 1.5, 2);
    expect(log).toMatchObject({ steps: 1, cover: { base: { zoom: 2 } } });
  });

  it("waits for the first preview", async () => {
    await openPanel({ coverPreview: null });
    expect(slider("Kiri-kanan")).toBeDisabled();
    expect(slider("Atas-bawah")).toBeDisabled();
    expect(slider("Zoom")).toBeEnabled();
    expect(screen.queryByText("Perbesar zoom untuk menggeser.")).toBeNull();
  });

  it("explains a direction without room", async () => {
    await openPanel({ coverPreview: preview({ can_move_y: false }) });
    expect(slider("Kiri-kanan")).toBeEnabled();
    expect(slider("Atas-bawah")).toBeDisabled();
    expect(slider("Atas-bawah")).toHaveAccessibleDescription("Perbesar zoom untuk menggeser.");
  });
});

describe("look of the words", () => {
  it("chooses one of three layouts", async () => {
    const { log } = await openPanel();
    expect(button("Bawah")).toHaveAttribute("aria-pressed", "true");
    await press("Bawah, teks kecil di atas");
    expect(log).toMatchObject({ steps: 1, cover: { layout: "bawah_kecil_atas" } });
    expect(button("Bawah")).toHaveAttribute("aria-pressed", "false");
    expect(button("Atas")).toBeEnabled();
  });

  it("offers the six fonts of the cover", async () => {
    const { log } = await openPanel();
    await press("Jenis huruf: Anton");
    expect(screen.getAllByRole("radio").map((el) => el.textContent?.replace("Fokus", ""))).toEqual([
      "Anton", "Bebas Neue", "Montserrat ExtraBold", "Poppins Black", "Archivo Black", "Rubik Bold",
    ]);
    fireEvent.click(screen.getByRole("radio", { name: "Rubik Bold" }));
    expect(log).toMatchObject({ steps: 1, cover: { font_family: "Rubik Bold" } });
  });

  it("switches capitals and darkens the picture", async () => {
    const { log } = await openPanel();
    fireEvent.click(toggle("Huruf kapital"));
    expect(log).toMatchObject({ steps: 1, cover: { uppercase: false } });
    slide("Redupkan latar", 30, 40);
    expect(log).toMatchObject({ steps: 2, cover: { dim: 40 } });
    expect(slider("Redupkan latar")).toHaveAttribute("max", "60");
  });

  it("warns when the words cover a face", async () => {
    const { change } = await openPanel();
    const warning = "Teks menutupi wajah. Coba tata letak lain atau geser gambarnya.";
    expect(screen.queryByText(warning)).toBeNull();
    await change({ coverPreview: preview({ text_covers_face: true }) });
    expect(screen.getByText(warning)).toBeInTheDocument();
  });
});

describe("accent", () => {
  const words = { ...COVER, text: "PIKIR TIGA KALI" };

  it("colors one word, yellow at first, and goes away again", async () => {
    const { log } = await openPanel({ cover: words });
    expect(button("Tanpa aksen")).toHaveAttribute("aria-pressed", "true");
    expect(screen.queryByLabelText("Warna aksen")).toBeNull();
    await press("TIGA");
    expect(log).toMatchObject({ steps: 1, cover: { accent_word: 1, accent_color: "#FFD400" } });
    expect(button("TIGA")).toHaveAttribute("aria-pressed", "true");
    fireEvent.change(screen.getByLabelText("Warna aksen"), { target: { value: "#ff0000" } });
    fireEvent.blur(screen.getByLabelText("Warna aksen"));
    expect(log).toMatchObject({ steps: 2, cover: { accent_color: "#ff0000" } });
    await press("KALI");
    expect(log.cover).toMatchObject({ accent_word: 2, accent_color: "#ff0000" });
    await press("Tanpa aksen");
    expect(log.cover).toMatchObject({ accent_word: null, accent_color: "#ff0000" });
  });

  it("shorter text clears an accent that is gone", async () => {
    const { log } = await openPanel({ cover: { ...words, accent_word: 2, accent_color: "#FFD400" } });
    fireEvent.change(screen.getByRole("textbox", { name: "Teks utama" }), { target: { value: "PIKIR TIGA" } });
    expect(log.cover?.accent_word).toBeNull();
    expect(button("Tanpa aksen")).toHaveAttribute("aria-pressed", "true");
  });

  it("is not offered without words", async () => {
    await openPanel();
    expect(queryButton("Tanpa aksen")).toBeNull();
  });
});

describe("what else is on the cover", () => {
  const LOGO = { logo: { asset_id: "l1", size: 160, enabled: false } };

  it("turns on the source label, the logo and the first frames", async () => {
    const { log } = await openPanel({ style: LOGO });
    for (const name of ["Label sumber", "Logo", "Tempel di awal video"]) fireEvent.click(toggle(name));
    expect(log).toMatchObject({ steps: 3, cover: { show_source_label: true, show_logo: true, first_frame: true } });
    expect(toggle("Tempel di awal video")).toHaveAccessibleDescription("Muncul sekejap di awal video.");
  });

  it("says what is missing for the label and the logo", async () => {
    await openPanel({ sourceLabelText: "" });
    expect(toggle("Label sumber")).toBeDisabled();
    expect(toggle("Label sumber")).toHaveAccessibleDescription("Isi nama sumber dulu di menu Sumber.");
    expect(toggle("Logo")).toBeDisabled();
    expect(toggle("Logo")).toHaveAccessibleDescription("Pilih logo dulu di menu Logo.");
  });

  it.each([
    ["of the project", {}, false],
    ["removed from this clip", { logo: null }, true],
  ])("knows a logo %s", async (_name, style, disabled) => {
    await openPanel({ style, projectStyle: LOGO });
    expect(toggle("Logo").hasAttribute("disabled")).toBe(disabled);
  });

  it("shows nothing of this before there is a cover", async () => {
    await openPanel({ cover: null });
    await advance(0);
    expect(screen.queryAllByRole("slider")).toEqual([]);
    expect(screen.queryAllByRole("checkbox")).toEqual([]);
    expect(queryButton("Hapus sampul")).toBeNull();
  });
});
