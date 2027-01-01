import { fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CARD, FRAME, VIDEO } from "./bumperHelpers";
import { bumperServer, errorResponse, jsonResponse, later, openBumpers } from "./bumperPanel";
import { advance, button, frameOut, press, queryButton } from "./coverHelpers";

let server: ReturnType<typeof bumperServer>;
const gallery = () => screen.getByRole("radiogroup", { name: "Preset kartu" });
const tile = (name: string) => within(gallery()).getByRole("radio", { name });
const tiles = () => within(gallery()).getAllByRole("radio");
const samples = () => [...gallery().querySelectorAll("img")];
const suggested = (preset: string) => `POST /api/clips/c1/bumpers/${preset}/suggest`;
const card = (text: string) => jsonResponse({ ...CARD, preset: "polaroid", text });
const pick = (name: string) => fireEvent.click(tile(name));

beforeEach(() => {
  vi.useFakeTimers();
  server = bumperServer();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("the tiles", () => {
  it("are the designs for the place, in the shape of the clip", async () => {
    await openBumpers({ aspect: "16:9" });
    await press("Kartu");
    expect(tiles()).toHaveLength(14);
    expect(samples()[0]).toHaveAttribute("src", "/api/clips/c1/bumpers/samples/foto_penuh?v=r1");
    expect(samples()[0]).toHaveAttribute("loading", "lazy");
    expect(samples()[0]).toHaveStyle({ aspectRatio: "1920 / 1080" });
    await press("Outro: Tidak ada");
    await press("Kartu");
    expect(tiles().map((el) => el.textContent)).toEqual(["Tonton Lengkapnya", "Part 2", "Kumpulan Momen", "Polos", "Latar buram"]);
  });

  it("ask for two samples at a time, so that other questions do not have to wait", async () => {
    await openBumpers();
    await press("Kartu");
    expect(samples()).toHaveLength(2);
    fireEvent.load(samples()[0]);
    expect(samples()).toHaveLength(3);
    fireEvent.error(samples()[1]);
    expect(samples()).toHaveLength(3); // the broken one is gone, the next one has come
  });

  it("stay usable when their sample cannot be shown", async () => {
    const { log } = await openBumpers();
    await press("Kartu");
    fireEvent.error(samples()[0]);
    pick("Foto Penuh");
    await vi.advanceTimersByTimeAsync(1);
    expect(log.bumpers?.intro).toEqual(CARD);
  });

  it("get a new address when the clip looks different", async () => {
    const { change } = await openBumpers();
    await press("Kartu");
    await change({ sampleRevision: "r2" });
    expect(samples()[0]).toHaveAttribute("src", "/api/clips/c1/bumpers/samples/foto_penuh?v=r2");
  });

  it("that failed can be asked for again", async () => {
    await openBumpers();
    await press("Kartu");
    expect(queryButton("Muat ulang contoh")).toBeNull();
    fireEvent.error(samples()[0]);
    const left = samples().length;
    await press("Muat ulang contoh");
    expect(samples()).toHaveLength(left);
    expect(samples()[0]).toHaveAttribute("src", "/api/clips/c1/bumpers/samples/foto_penuh?v=r1");
    expect(queryButton("Muat ulang contoh")).toBeNull();
  });

  it("are walked through with the arrow keys, which the player must not hear", async () => {
    await openBumpers();
    await press("Kartu");
    const heard = vi.fn();
    window.addEventListener("keydown", heard);
    expect(tiles().filter((el) => el.tabIndex === 0)).toEqual([tile("Foto Penuh")]);
    fireEvent.keyDown(tile("Foto Penuh"), { key: "ArrowRight" });
    expect(tile("Zoom Wajah")).toHaveFocus();
    fireEvent.keyDown(tile("Zoom Wajah"), { key: "End" });
    expect(tile("Latar buram")).toHaveFocus();
    expect(heard).not.toHaveBeenCalled();
    window.removeEventListener("keydown", heard);
    expect(server.posts).toEqual([]);
  });
});

describe("picking a design", () => {
  it("still lands when a save tidied the text in the meantime", async () => {
    const waiting = later();
    server.suggest = () => waiting.reply;
    const { log, undoTo } = await openBumpers({ bumpers: { intro: { ...CARD, text: "Halo  dunia " }, outro: null } });
    pick("Polaroid");
    undoTo({ intro: { ...CARD, text: "Halo dunia" }, outro: null });
    await waiting.answer(card("Baru"));
    expect(log.bumpers?.intro).toMatchObject({ text: "Baru" });
  });

  it("is not stopped by a picture that was asked for earlier", async () => {
    const [frame, suggestion] = [later(), later()];
    server.frame = () => frame.reply;
    server.suggest = () => suggestion.reply;
    const { log } = await openBumpers({ bumpers: { intro: CARD, outro: null }, playerTime: 15 });
    await press("Pakai frame di posisi pemutar");
    pick("Polaroid");
    await frame.answer(jsonResponse(frameOut({ ...FRAME, source_t: 25 })));
    await suggestion.answer(card("Baru"));
    expect(log).toMatchObject({ bumpers: { intro: { text: "Baru" } }, steps: 1 });
  });

  it("says so when the card changed while it was being made", async () => {
    const waiting = later();
    server.suggest = () => waiting.reply;
    const { log, undoTo } = await openBumpers({ bumpers: { intro: CARD, outro: null } });
    pick("Polaroid");
    expect(button("Potong")).toBeDisabled(); // a change now would be lost
    expect(screen.getByRole("slider", { name: "Durasi" })).toBeDisabled();
    undoTo({ intro: { ...CARD, transition: "potong" }, outro: null });
    await waiting.answer(card("Baru"));
    expect(log.bumpers?.intro).toMatchObject({ preset: "foto_penuh", transition: "potong" });
    expect(screen.getByRole("alert")).toHaveTextContent("Kartu berubah saat preset disiapkan. Pilih presetnya lagi.");
  });

  it("keeps its own pictures when one that was asked for earlier comes after it", async () => {
    const frame = later();
    server.frame = () => frame.reply;
    server.suggest = () => card("Baru");
    const { log } = await openBumpers({ bumpers: { intro: CARD, outro: null }, playerTime: 15 });
    await press("Pakai frame di posisi pemutar");
    pick("Polaroid");
    await advance(0);
    const made = structuredClone(log.bumpers);
    expect(made?.intro).toMatchObject({ text: "Baru" });
    await frame.answer(jsonResponse(frameOut({ ...FRAME, source_t: 25 })));
    expect(log).toMatchObject({ bumpers: made, steps: 1 });
  });

  it("uses a picture that came in the meantime when no new card could be made", async () => {
    const [frame, suggestion] = [later(), later()];
    server.frame = () => frame.reply;
    server.suggest = () => suggestion.reply;
    const { log } = await openBumpers({ bumpers: { intro: CARD, outro: null }, playerTime: 15 });
    await press("Pakai frame di posisi pemutar");
    pick("Polaroid");
    await frame.answer(jsonResponse(frameOut({ ...FRAME, source_t: 25 })));
    await suggestion.answer(errorResponse("Tidak ada orang yang terlihat di klip ini."));
    fireEvent.click(within(screen.getByRole("dialog", { name: "Atur Crop Gambar 1" })).getByRole("button", { name: "Simpan" }));
    await advance(0);
    expect(log.bumpers?.intro).toMatchObject({
      preset: "foto_penuh",
      pictures: [{ source_t: 25, crop: { x0: 0, y0: 0, x1: 1, y1: 1 } }],
    });
  });

  it("says so when the clip was locked in the meantime", async () => {
    const waiting = later();
    server.suggest = () => waiting.reply;
    const { log, change } = await openBumpers({ bumpers: { intro: CARD, outro: null } });
    pick("Polaroid");
    await change({ locked: true });
    await waiting.answer(card("Baru"));
    expect(log).toMatchObject({ bumpers: { intro: CARD }, steps: 0 });
    expect(screen.getByRole("alert")).toHaveTextContent("Klip sedang dikunci. Pilih presetnya lagi nanti.");
  });

  it("asks for a card with what was chosen so far, and puts it in as one step", async () => {
    const waiting = later();
    server.suggest = () => waiting.reply;
    const { log } = await openBumpers({ bumpers: { intro: CARD, outro: null } });
    pick("Polaroid");
    expect(screen.getByText("Menyiapkan kartu...")).toHaveAttribute("role", "status");
    expect(screen.getByRole("textbox", { name: "Teks utama" })).toBeDisabled();
    expect(server.posts).toEqual([suggested("intro")]);
    expect(server.bodies).toEqual([{ preset: "polaroid", current: CARD }]);
    await waiting.answer(card("Baru"));
    expect(screen.queryByText("Menyiapkan kartu...")).toBeNull();
    expect(log).toMatchObject({ bumpers: { intro: { preset: "polaroid", text: "Baru" } }, steps: 1 });
    expect(log.onShowBumper).toHaveBeenCalled();
    expect(tile("Polaroid")).toBeChecked();
  });

  it("does not send a video along as if it were a card", async () => {
    await openBumpers({ bumpers: { intro: VIDEO, outro: null } });
    await press("Kartu");
    pick("Polaroid");
    expect(server.bodies).toEqual([{ preset: "polaroid", current: null }]);
  });

  it("only the last picked preset lands", async () => {
    const [first, second] = [later(), later()];
    const replies = [first.reply, second.reply];
    server.suggest = () => replies.shift() ?? card("tidak diminta");
    const { log } = await openBumpers();
    await press("Kartu");
    pick("Polaroid");
    pick("Majalah");
    await second.answer(card("Kedua"));
    await first.answer(card("Pertama"));
    expect(log).toMatchObject({ bumpers: { intro: { text: "Kedua" } }, steps: 1 });
  });

  it.each([
    ["Undo", async (panel: Awaited<ReturnType<typeof openBumpers>>) => panel.undoTo(null)],
    ["going to the outro", async () => press("Outro: Tidak ada")],
    ["closing the menu", async (panel: Awaited<ReturnType<typeof openBumpers>>) => panel.change({ open: false })],
    ["opening another clip", async (panel: Awaited<ReturnType<typeof openBumpers>>) => panel.change({ clipId: "c2" })],
  ])("a late suggestion is dropped after %s", async (_name, leave) => {
    const waiting = later();
    server.suggest = () => waiting.reply;
    const panel = await openBumpers({ bumpers: { intro: CARD, outro: null } });
    pick("Polaroid");
    await leave(panel);
    const before = structuredClone(panel.log.bumpers);
    await waiting.answer(card("Terlambat"));
    expect(panel.log).toMatchObject({ bumpers: before, steps: 0 });
  });

  it("says why it failed and keeps the card", async () => {
    server.suggest = () => errorResponse("Tidak ada orang yang terlihat di klip ini.");
    const { log } = await openBumpers({ bumpers: { intro: CARD, outro: null } });
    pick("Stiker Orang");
    await vi.advanceTimersByTimeAsync(1);
    expect(await vi.waitFor(() => screen.getByRole("alert"))).toHaveTextContent("Tidak ada orang yang terlihat di klip ini.");
    expect(log).toMatchObject({ bumpers: { intro: CARD }, steps: 0 });
    expect(tile("Foto Penuh")).toBeChecked();
  });

  it("does not ask again for the design in use", async () => {
    await openBumpers({ bumpers: { intro: CARD, outro: null } });
    pick("Foto Penuh");
    expect(server.posts).toEqual([]);
  });
});

describe("a random card", () => {
  const asked = "POST /api/clips/c1/bumpers/intro/random";

  it("comes in as one step, made with what was chosen so far", async () => {
    const waiting = later();
    server.random = () => waiting.reply;
    const { log, undoTo } = await openBumpers({ bumpers: { intro: CARD, outro: null } });
    await press("Acak");
    expect(screen.getByText("Menyiapkan kartu...")).toHaveAttribute("role", "status");
    expect([server.posts, server.bodies]).toEqual([[asked], [{ current: CARD }]]);
    await waiting.answer(jsonResponse({ ...CARD, preset: "majalah" }));
    expect(log).toMatchObject({ bumpers: { intro: { preset: "majalah" } }, steps: 1 });
    expect(tile("Majalah")).toBeChecked();
    expect(log.onShowBumper).toHaveBeenCalled();
    undoTo({ intro: CARD, outro: null });
    expect(tile("Foto Penuh")).toBeChecked();
  });

  it("does not need a card to start from", async () => {
    const { log } = await openBumpers({ bumpers: { intro: VIDEO, outro: null } });
    await press("Kartu");
    await press("Acak");
    expect(server.bodies).toEqual([{ current: null }]);
    expect(log.bumpers?.intro).toMatchObject({ preset: "majalah" });
  });

  it("comes once when the button is pressed twice", async () => {
    const [first, second] = [later(), later()];
    const replies = [first.reply, second.reply];
    server.random = () => replies.shift() ?? card("tidak diminta");
    const { log } = await openBumpers({ bumpers: { intro: CARD, outro: null } });
    fireEvent.click(button("Acak"));
    fireEvent.click(button("Acak"));
    await second.answer(card("Kedua"));
    await first.answer(card("Pertama"));
    expect(log).toMatchObject({ bumpers: { intro: { text: "Kedua" } }, steps: 1 });
  });

  it("gives way to a design that is picked after it", async () => {
    const waiting = later();
    server.random = () => waiting.reply;
    server.suggest = () => card("Dipilih");
    const { log } = await openBumpers({ bumpers: { intro: CARD, outro: null } });
    await press("Acak");
    pick("Polaroid");
    await advance(0);
    await waiting.answer(card("Terlambat"));
    expect(log).toMatchObject({ bumpers: { intro: { text: "Dipilih" } }, steps: 1 });
  });

  it("is dropped when another kind is looked at", async () => {
    const waiting = later();
    server.random = () => waiting.reply;
    const { log } = await openBumpers({ bumpers: { intro: CARD, outro: null } });
    await press("Acak");
    await press("Video");
    await waiting.answer(card("Terlambat"));
    expect(log).toMatchObject({ bumpers: { intro: CARD }, steps: 0 });
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("says why there is none and keeps the card", async () => {
    server.random = () => errorResponse("Tidak ada preset lain yang cocok.");
    const { log } = await openBumpers({ bumpers: { intro: CARD, outro: null } });
    await press("Acak");
    expect(screen.getByRole("alert")).toHaveTextContent("Tidak ada preset lain yang cocok.");
    expect(log).toMatchObject({ bumpers: { intro: CARD }, steps: 0 });
  });
});
