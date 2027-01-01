import { fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CardBumper } from "../editor/bumper/bumperDoc";
import { CARD, FRAME, PREVIEW } from "./bumperHelpers";
import { bumperServer, DING, openBumpers, type BumperPanelOptions } from "./bumperPanel";
import { advance, button, candidate, materials, press, queryButton } from "./coverHelpers";

let server: ReturnType<typeof bumperServer>;
const field = (name: string) => screen.getByRole("textbox", { name });
const slider = (name: string) => screen.getByRole("slider", { name });
const type = (name: string, value: string) => fireEvent.change(field(name), { target: { value } });
const openCard = (changes: Partial<CardBumper> = {}, options: BumperPanelOptions = {}) =>
  openBumpers({ bumpers: { intro: { ...CARD, ...changes }, outro: null }, ...options });
const SECOND = { ...FRAME, source_t: 20 };
const TWO = { preset: "belah_dua", pictures: [FRAME, SECOND] } satisfies Partial<CardBumper>;

beforeEach(() => {
  vi.useFakeTimers();
  server = bumperServer();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("pictures", () => {
  it("are as many as the design needs", async () => {
    const { undoTo } = await openCard(TWO);
    expect(button("Gambar 1")).toHaveAttribute("aria-pressed", "true");
    expect(button("Gambar 2")).toHaveAttribute("aria-pressed", "false");
    expect(queryButton("Gambar 3")).toBeNull();
    undoTo({ intro: { ...CARD, preset: "polos_warna", pictures: [] }, outro: null });
    expect(queryButton("Gambar 1")).toBeNull();
    expect(queryButton("Cari frame")).toBeNull();
  });

  it("only the chosen one is replaced, by a found frame", async () => {
    const base = { ...FRAME, source_t: 15.5 };
    server.materials = materials({ frames: { ...materials().frames, items: [candidate(15.5, { base })] } });
    const { log } = await openCard(TWO);
    await press("Gambar 2");
    await press("Frame 00:05");
    expect(log).toMatchObject({ bumpers: { intro: { pictures: [FRAME, base] } }, steps: 1 });
    expect(log.onShowBumper).toHaveBeenCalled();
  });

  it("can come from where the player is", async () => {
    const { log } = await openCard(TWO, { playerTime: 15 });
    await press("Pakai frame di posisi pemutar");
    expect(server.posts).toEqual(["POST /api/clips/c1/cover/frame"]);
    fireEvent.click(within(screen.getByRole("dialog", { name: "Atur Crop Gambar 1" })).getByRole("button", { name: "Simpan" }));
    await advance(0);
    expect(server.posts).toContain("POST /api/clips/c1/cover/frames/save");
    expect(log.bumpers?.intro).toMatchObject({
      pictures: [{ ...FRAME, source_t: 25, crop: { x0: 0, y0: 0, x1: 1, y1: 1 } }, SECOND],
    });
  });

  it("can be the user's own", async () => {
    server.images = [{ id: "g1", type: "image", url: "/g1.png", name: "logo.png", width: 800, height: 800, hidden: false }];
    const { log } = await openCard();
    await press("Pakai gambar sendiri");
    await press("logo.png");
    fireEvent.click(within(screen.getByRole("dialog", { name: "Atur Crop Gambar 1" })).getByRole("button", { name: "Simpan" }));
    await advance(0);
    expect(log.bumpers?.intro).toMatchObject({
      pictures: [{ kind: "asset", asset_id: "g1", x: null, focus_y: null, zoom: 1, crop: { x0: 0, y0: 0, x1: 1, y1: 1 } }],
    });
  });

  it("are moved and enlarged from where the server drew them", async () => {
    const places = [{ x: 0.1, focus_y: 0.2, can_move_x: false, can_move_y: false }, ...PREVIEW.pictures];
    const { log } = await openCard(TWO, { bumperPreview: { ...PREVIEW, pictures: places } });
    expect(slider("Kiri-kanan")).toBeDisabled();
    await press("Gambar 2");
    expect(slider("Kiri-kanan")).toHaveValue("40");
    expect(slider("Atas-bawah")).toBeDisabled();
    fireEvent.change(slider("Kiri-kanan"), { target: { value: "70" } });
    fireEvent.blur(slider("Kiri-kanan"));
    fireEvent.change(slider("Zoom"), { target: { value: "2" } });
    fireEvent.blur(slider("Zoom"));
    expect(log).toMatchObject({ bumpers: { intro: { pictures: [FRAME, { ...SECOND, x: 0.7, zoom: 2 }] } }, steps: 2 });
  });

  it("says when the text lies over a face", async () => {
    await openCard({}, { bumperPreview: { ...PREVIEW, text_covers_face: true } });
    expect(screen.getByText("Teks menutupi wajah. Geser gambar atau pendekkan teks.")).toHaveAttribute("role", "status");
  });
});

describe("texts", () => {
  it("show how much room is left", async () => {
    await openCard({ text: "Halo dok" });
    expect(field("Teks utama")).toHaveAttribute("maxlength", "40");
    expect(field("Teks utama")).toHaveAccessibleDescription("Sisa 32 huruf");
    expect(field("Teks kecil")).toHaveAttribute("maxlength", "50");
    expect(field("Teks kecil")).toHaveAccessibleDescription("Sisa 50 huruf");
  });

  it("count letters like the server does", async () => {
    await openCard({ text: `${"a".repeat(37)}😀😀😀` });
    expect(field("Teks utama")).toHaveAccessibleDescription("Sisa 0 huruf");
  });

  it("typing is one step, and the accent stays on its word", async () => {
    const { log } = await openCard({ text: "PIKIR TIGA", accent_word: 1 });
    type("Teks utama", "AYO PIKIR TIGA");
    type("Teks utama", "AYO PIKIR TIGA KALI");
    fireEvent.blur(field("Teks utama"));
    expect(log).toMatchObject({ bumpers: { intro: { text: "AYO PIKIR TIGA KALI", accent_word: 2 } }, steps: 1 });
    expect(button("TIGA")).toHaveAttribute("aria-pressed", "true");
    await press("KALI");
    expect(log.bumpers?.intro).toMatchObject({ accent_word: 3 });
    await press("Tanpa aksen");
    expect(log.bumpers?.intro).toMatchObject({ accent_word: null });
  });

  it("keeps typing when the panel closes", async () => {
    const { log, change } = await openCard();
    type("Teks kecil", "Kata Budi");
    await change({ open: false });
    expect(log).toMatchObject({ bumpers: { intro: { small_text: "Kata Budi" } }, steps: 1 });
    expect(log.flushNow).toHaveBeenCalled();
  });

  it.each([["kutipan", true], ["kotak_pesan", true], ["foto_penuh", false]] as const)(
    "reminds of whose words they are: %s", async (preset, reminds) => {
      await openCard({ preset });
      expect(screen.queryAllByText("Pastikan ucapan ini milik orang di gambar.")).toHaveLength(reminds ? 1 : 0);
    });
});

describe("the look", () => {
  it("starts from the design's own colors, and can go back to them", async () => {
    const { log } = await openCard();
    const main = screen.getByLabelText("Warna utama");
    expect(main).toHaveValue("#ffffff");
    expect(screen.getByLabelText("Warna aksen")).toHaveValue("#ffd21f");
    expect(button("Kembalikan bawaan preset")).toBeDisabled();
    fireEvent.change(main, { target: { value: "#112233" } });
    fireEvent.blur(main);
    fireEvent.change(screen.getByLabelText("Warna aksen"), { target: { value: "#445566" } });
    fireEvent.blur(screen.getByLabelText("Warna aksen"));
    expect(log).toMatchObject({ bumpers: { intro: { color: "#112233", accent_color: "#445566" } }, steps: 2 });
    await press("Kembalikan bawaan preset");
    expect(log).toMatchObject({ bumpers: { intro: { color: null, accent_color: null, font_family: null } }, steps: 3 });
  });

  it("has the design's font until another one is picked", async () => {
    const { log } = await openCard();
    fireEvent.click(button(/^Jenis huruf/));
    const dialog = within(screen.getByRole("dialog"));
    fireEvent.click(dialog.getByRole("radio", { name: /Lilita One/ }));
    expect(log.bumpers?.intro).toMatchObject({ font_family: "Lilita One" });
  });

  it("shows a logo only when there is one", async () => {
    await openCard();
    expect(screen.getByRole("checkbox", { name: "Logo" })).toBeDisabled();
    expect(screen.getByText("Pilih logo dulu di menu Logo.")).toBeInTheDocument();
  });

  it("puts the logo of the clip on the card", async () => {
    const { log } = await openCard({}, { style: { logo: { asset_id: "l1" } } });
    fireEvent.click(screen.getByRole("checkbox", { name: "Logo" }));
    expect(log.bumpers?.intro).toMatchObject({ show_logo: true });
  });
});

describe("the sound", () => {
  it("is chosen from the effects that are there, and can be heard first", async () => {
    const { log } = await openCard();
    expect(button("Tanpa suara")).toHaveAttribute("aria-pressed", "true");
    expect(screen.queryByRole("slider", { name: "Volume suara" })).toBeNull();
    await press("Pilih suara");
    expect(screen.queryByText("Lagu")).toBeNull();
    expect(screen.queryByText("Lama")).toBeNull();
    await press("Dengar Ding");
    expect(log.toggleSound).toHaveBeenCalledWith(DING);
    await press("Pakai Ding");
    expect(log).toMatchObject({ bumpers: { intro: { sound: { source: "builtin", sound_id: "ding", volume: 100 } } }, steps: 1 });
    fireEvent.change(slider("Volume suara"), { target: { value: "40" } });
    fireEvent.blur(slider("Volume suara"));
    expect(log.bumpers?.intro).toMatchObject({ sound: { volume: 40 } });
    await press("Tanpa suara");
    expect(log.bumpers?.intro).toMatchObject({ sound: null });
  });

  it.each(["loading", "error"] as const)("is not called missing while the list is not there: %s", async (soundStatus) => {
    await openBumpers({
      bumpers: { intro: { ...CARD, sound: { source: "builtin", sound_id: "ding", volume: 80 } }, outro: null }, soundStatus,
    });
    expect(screen.queryByText(/tidak ada di daftar/)).toBeNull();
  });

  it("names a sound that is no longer in the list", async () => {
    await openCard({ sound: { source: "asset", sound_id: "old", volume: 80 } });
    expect(screen.getByText("Suara: Lama")).toBeInTheDocument();
  });
});
