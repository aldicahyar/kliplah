import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, renderHook, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CoverPreview } from "../api/cover";
import type { CardPicturesProps } from "../editor/library/bumper/CardPictures";
import { SavedBumpers, type SavedBumpersProps } from "../editor/library/bumper/SavedBumpers";
import { useCardSuggestion } from "../editor/library/bumper/useCardSuggestion";
import { CARD, TEASER, VIDEO } from "./bumperHelpers";
import { bumperServer, errorResponse, jsonResponse, later, openBumpers, saved } from "./bumperPanel";
import { advance, button, press, queryButton } from "./coverHelpers";
import { capsule, renderWithNotices } from "./noticeHarness";

const WITH_CARD = { bumpers: { intro: CARD, outro: null } };
const FROM_CLIP = "Gambar, teks, durasi, transisi, dan suara intro diatur per klip.";
let server: ReturnType<typeof bumperServer>;
const have = (...presets: ReturnType<typeof saved>[]) => {
  server.collection = () => jsonResponse({ presets });
};
const nameIt = async (name: string) => {
  fireEvent.change(screen.getByRole("textbox", { name: "Nama preset" }), { target: { value: name } });
  await press("Simpan");
};
const menu = async (name: string, item: string) => {
  await press(`Menu bumper ${name}`);
  fireEvent.click(screen.getByRole("menuitem", { name: item }));
  await advance(0);
};

beforeEach(() => {
  vi.useFakeTimers();
  server = bumperServer();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("the collection", () => {
  it("only shows what was saved for the place that is open", async () => {
    have(saved(), saved({ id: "s2", name: "Penutup", position: "outro" }));
    await openBumpers();
    expect(screen.getByText("Koleksi saya")).toBeInTheDocument();
    expect(button("Pakai Kartu saya")).toBeInTheDocument();
    expect(queryButton("Pakai Penutup")).toBeNull();
    await press("Outro: Tidak ada");
    expect(button("Pakai Penutup")).toBeInTheDocument();
    expect(queryButton("Pakai Kartu saya")).toBeNull();
  });

  it("says that it is empty", async () => {
    await openBumpers();
    expect(screen.getByText("Belum ada bumper tersimpan untuk intro.")).toBeInTheDocument();
    await press("Outro: Tidak ada");
    expect(screen.getByText("Belum ada bumper tersimpan untuk outro.")).toBeInTheDocument();
  });

  it("shows that it is loading, and offers another try when that failed", async () => {
    const waiting = later();
    server.collection = () => waiting.reply;
    await openBumpers();
    expect(screen.getByText("Memuat koleksi...")).toBeInTheDocument();
    await waiting.answer(errorResponse("rusak", 500));
    await advance(0);
    expect(screen.getByRole("alert")).toHaveTextContent("Koleksi gagal dimuat.");
    have(saved());
    await press("Coba lagi");
    await advance(0);
    expect(button("Pakai Kartu saya")).toBeInTheDocument();
  });

  it("shows a card with this clip, and a video by its length", async () => {
    have(saved(), saved({ id: "s2", name: "Logo", bumper: VIDEO }));
    await openBumpers();
    const image = button("Pakai Kartu saya").querySelector("img");
    expect(image).toHaveAttribute("src", "/api/clips/c1/bumpers/saved/s1/sample?v=r1%202026-12-30T09%3A00%3A00Z");
    expect(button("Pakai Logo")).toHaveTextContent("Video 2,0 dtk");
    expect(button("Pakai Logo").querySelector("img")).toBeNull();
  });

  it("keeps what cannot be read in sight, to be deleted only", async () => {
    have(saved({ bumper: null, problem: "Bumper ini tidak bisa dibaca lagi. Hapus lalu buat ulang." }));
    await openBumpers(WITH_CARD);
    expect(screen.getByText("Bumper ini tidak bisa dibaca lagi. Hapus lalu buat ulang.")).toBeInTheDocument();
    expect(queryButton("Pakai Kartu saya")).toBeNull();
    await press("Menu bumper Kartu saya");
    expect(screen.getAllByRole("menuitem").map((el) => el.textContent)).toEqual(["Hapus"]);
  });
});

describe("saving", () => {
  it("stores what is in the clip now, after what was still being typed", async () => {
    const { log } = await openBumpers(WITH_CARD);
    fireEvent.change(screen.getByRole("textbox", { name: "Teks utama" }), { target: { value: "Baru diketik" } });
    await press("Simpan ke koleksi");
    expect(screen.getByText(FROM_CLIP)).toBeInTheDocument();
    await nameIt("Kartu pagi");
    await advance(0);
    expect(log.steps).toBe(1);
    expect(log.flushNow).toHaveBeenCalled();
    expect(server.posts).toEqual(["POST /api/bumper-presets"]);
    expect(server.bodies).toEqual([{ name: "Kartu pagi", position: "intro", bumper: { ...CARD, text: "Baru diketik" } }]);
    expect(capsule()).toHaveTextContent('"Baru" disimpan ke koleksi.');
    expect(screen.queryByRole("textbox", { name: "Nama preset" })).toBeNull();
    expect(button("Simpan ke koleksi")).toHaveFocus();
  });

  it("keeps the name and says why it was refused", async () => {
    server.store = () => errorResponse("Nama itu sudah dipakai.");
    await openBumpers(WITH_CARD);
    await press("Simpan ke koleksi");
    await nameIt("Kartu pagi");
    await advance(0);
    expect(screen.getByRole("alert")).toHaveTextContent("Nama itu sudah dipakai.");
    expect(screen.getByRole("textbox", { name: "Nama preset" })).toHaveValue("Kartu pagi");
  });

  it("tells what an outro will not take along, and nothing for a video", async () => {
    const { undoTo } = await openBumpers({ bumpers: { intro: VIDEO, outro: { ...CARD, preset: "part_dua" } } });
    await press("Simpan ke koleksi");
    expect(screen.queryByText(/yang memakainya\.$/)).toBeNull();
    await press("Outro: Part 2");
    await press("Simpan ke koleksi");
    expect(screen.getByText("Gambar akan diambil dari klip yang memakainya.")).toBeInTheDocument();
    undoTo(null);
    expect(screen.queryByRole("textbox", { name: "Nama preset" })).toBeNull();
  });

  it("tells that only the words stay behind when no picture is of the clip", async () => {
    await openBumpers({ bumpers: { intro: { ...CARD, preset: "polos_warna", pictures: [] }, outro: null } });
    await press("Simpan ke koleksi");
    expect(screen.getByText("Teks, durasi, transisi, dan suara intro diatur per klip.")).toBeInTheDocument();
  });

  it("happens once, and cannot be called off while the clip is still being saved", async () => {
    let finish: (ok: boolean) => void = () => {};
    const { log } = await openBumpers(WITH_CARD);
    log.flushNow.mockReturnValue(new Promise<boolean>((done) => { finish = done; }));
    await press("Simpan ke koleksi");
    await nameIt("Kartu pagi");
    expect(button("Batal")).toBeDisabled();
    fireEvent.submit(screen.getByRole("textbox", { name: "Nama preset" }));
    finish(true);
    await advance(0);
    expect(server.posts).toEqual(["POST /api/bumper-presets"]);
  });

  it.each([
    ["nothing", null, "Pilih kartu atau video dulu untuk disimpan ke koleksi."],
    ["a teaser", TEASER, "Cuplikan berisi momen klip ini, jadi tidak bisa disimpan ke koleksi."],
  ])("is not possible for %s, and says why", async (_name, intro, reason) => {
    await openBumpers({ bumpers: { intro, outro: null } });
    expect(button("Simpan ke koleksi")).toBeDisabled();
    expect(button("Simpan ke koleksi")).toHaveAccessibleDescription(reason);
  });

  it("is not possible for a kind that is only being looked at", async () => {
    await openBumpers(WITH_CARD);
    await press("Video");
    expect(button("Simpan ke koleksi")).toBeDisabled();
  });
});

describe("using", () => {
  it("asks for the card made for this clip, and puts it in as one step", async () => {
    have(saved());
    const waiting = later();
    server.use = () => waiting.reply;
    const { log } = await openBumpers();
    await press("Pakai Kartu saya");
    expect(screen.getByText("Menyiapkan kartu...")).toHaveAttribute("role", "status");
    expect(server.posts).toEqual(["POST /api/clips/c1/bumpers/intro/from-saved"]);
    expect(server.bodies).toEqual([{ preset_id: "s1" }]);
    await waiting.answer(jsonResponse(CARD));
    expect(log).toMatchObject({ bumpers: { intro: CARD }, steps: 1 });
    expect(log.onShowBumper).toHaveBeenCalled();
    expect(screen.getByRole("radiogroup", { name: "Preset kartu" })).toBeInTheDocument();
  });

  it("puts in a video as well, and leaves another kind that was looked at", async () => {
    have(saved({ name: "Logo", bumper: VIDEO }));
    server.use = () => jsonResponse(VIDEO);
    const { log } = await openBumpers(WITH_CARD);
    await press("Cuplikan");
    await press("Pakai Logo");
    expect(log).toMatchObject({ bumpers: { intro: VIDEO }, steps: 1 });
    expect(button("Video")).toHaveAttribute("aria-pressed", "true");
  });

  it("does not make a step of what is already there", async () => {
    have(saved());
    const { log } = await openBumpers(WITH_CARD);
    await press("Pakai Kartu saya");
    expect(log.steps).toBe(0);
    expect(log.onShowBumper).toHaveBeenCalled();
  });

  it("only the last wish lands: a saved card, then a design", async () => {
    have(saved());
    const waiting = later();
    server.use = () => waiting.reply;
    server.suggest = () => jsonResponse({ ...CARD, preset: "polaroid" });
    const { log } = await openBumpers(WITH_CARD);
    await press("Pakai Kartu saya");
    fireEvent.click(screen.getByRole("radio", { name: "Polaroid" }));
    await advance(0);
    await waiting.answer(jsonResponse({ ...CARD, preset: "majalah" }));
    expect(log).toMatchObject({ bumpers: { intro: { preset: "polaroid" } }, steps: 1 });
  });

  it("keeps the old one when the clip changed or was locked in the meantime", async () => {
    have(saved());
    const replies = [later(), later()];
    const [first, second] = replies;
    server.use = () => replies.shift()?.reply ?? jsonResponse(CARD);
    const { log, undoTo, change } = await openBumpers(WITH_CARD);
    await press("Pakai Kartu saya");
    undoTo(null);
    await first.answer(jsonResponse({ ...CARD, text: "Terlambat" }));
    expect(log).toMatchObject({ bumpers: null, steps: 0 });
    expect(screen.getByRole("alert")).toHaveTextContent("Kartu berubah saat preset disiapkan. Pilih presetnya lagi.");
    await press("Pakai Kartu saya");
    await change({ locked: true });
    await second.answer(jsonResponse(CARD));
    expect(log.bumpers).toBeNull();
    expect(screen.getByRole("alert")).toHaveTextContent("Klip sedang dikunci. Pilih presetnya lagi nanti.");
  });

  it("says why it cannot be used", async () => {
    have(saved());
    server.use = () => errorResponse("Gambar di bumper ini sudah tidak ada.");
    await openBumpers();
    await press("Pakai Kartu saya");
    expect(screen.getByRole("alert")).toHaveTextContent("Gambar di bumper ini sudah tidak ada.");
  });
});

describe("changing what was saved", () => {
  beforeEach(() => have(saved()));

  it("replaces it with the bumper of this clip, after asking", async () => {
    server.store = () => jsonResponse(saved());
    await openBumpers(WITH_CARD);
    await menu("Kartu saya", "Perbarui dari klip ini");
    const dialog = within(screen.getByRole("dialog"));
    expect(dialog.getByText(FROM_CLIP)).toBeInTheDocument();
    fireEvent.click(dialog.getByRole("button", { name: "Perbarui" }));
    await advance(0);
    expect(server.posts).toEqual(["PATCH /api/bumper-presets/s1"]);
    expect(server.bodies).toEqual([{ bumper: CARD }]);
    expect(capsule()).toHaveTextContent('"Kartu saya" diperbarui.');
  });

  it("cannot be called off once it is on its way", async () => {
    let finish: (ok: boolean) => void = () => {};
    const { log } = await openBumpers(WITH_CARD);
    log.flushNow.mockReturnValue(new Promise<boolean>((done) => { finish = done; }));
    await menu("Kartu saya", "Perbarui dari klip ini");
    const dialog = within(screen.getByRole("dialog"));
    fireEvent.click(dialog.getByRole("button", { name: "Perbarui" }));
    await advance(0);
    expect(dialog.getByRole("button", { name: "Batal" })).toBeDisabled();
    finish(true);
    await advance(0);
    expect(server.posts).toEqual(["PATCH /api/bumper-presets/s1"]);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("cannot be replaced by nothing", async () => {
    await openBumpers();
    await press("Menu bumper Kartu saya");
    expect(screen.getByRole("menuitem", { name: "Perbarui dari klip ini" })).toHaveAttribute("aria-disabled", "true");
  });

  it("gets another name", async () => {
    server.store = () => jsonResponse(saved({ name: "Lain" }));
    await openBumpers();
    await menu("Kartu saya", "Ganti nama");
    expect(screen.getByRole("textbox", { name: "Nama preset" })).toHaveValue("Kartu saya");
    await nameIt("Lain");
    await advance(0);
    expect(server.bodies).toEqual([{ name: "Lain" }]);
    expect(screen.queryByRole("textbox", { name: "Nama preset" })).toBeNull();
  });

  it("is deleted after asking, and the clip keeps its bumper", async () => {
    server.store = () => {
      have();
      return new Response(null, { status: 204 });
    };
    const { log } = await openBumpers(WITH_CARD);
    await menu("Kartu saya", "Hapus");
    const dialog = within(screen.getByRole("dialog"));
    expect(dialog.getByText(/Klip yang sudah memakainya tidak berubah\.$/)).toBeInTheDocument();
    expect(server.posts).toEqual([]);
    fireEvent.click(dialog.getByRole("button", { name: "Hapus" }));
    await advance(0);
    expect(server.posts).toEqual(["DELETE /api/bumper-presets/s1"]);
    expect(queryButton("Pakai Kartu saya")).toBeNull();
    expect(log).toMatchObject({ bumpers: { intro: CARD }, steps: 0 });
    expect(button("Simpan ke koleksi")).toHaveFocus();
  });

  it("says why it could not be deleted", async () => {
    server.store = () => errorResponse("Server sibuk.");
    await openBumpers();
    await menu("Kartu saya", "Hapus");
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Hapus" }));
    await advance(0);
    expect(within(screen.getByRole("dialog")).getByRole("alert")).toHaveTextContent("Server sibuk.");
  });

  it("tells that it was gone when it had been deleted elsewhere", async () => {
    server.store = () => {
      have();
      return jsonResponse({ error: { code: "NOT_FOUND", message: "Bumper tidak ditemukan." } }, 404);
    };
    await openBumpers(WITH_CARD);
    await menu("Kartu saya", "Ganti nama");
    await nameIt("Lain");
    await advance(0);
    expect(screen.getByRole("alert")).toHaveTextContent("Bumper tidak ditemukan.");
  });
});

async function openSavedBumpers(overrides: Partial<SavedBumpersProps> = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const props: SavedBumpersProps = {
    clipId: "c1",
    position: "intro",
    aspect: "9:16",
    sampleRevision: "r1",
    bumper: null,
    settled: async () => overrides.bumper ?? null,
    onUse: vi.fn(),
    children: null,
    ...overrides,
  };
  renderWithNotices(
    <QueryClientProvider client={client}>
      <SavedBumpers {...props} />
    </QueryClientProvider>,
  );
  await advance(0);
  return props;
}

describe("cards-only collection reuse", () => {
  it("hides saved video items while keeping cards and unreadable entries visible", async () => {
    have(
      saved({ id: "s-card", name: "Kartu pagi" }),
      saved({ id: "s-video", name: "Logo pembuka", bumper: VIDEO }),
      saved({ id: "s-broken", name: "Entri rusak", bumper: null, problem: "Bumper ini tidak bisa dibaca lagi." }),
    );
    await openSavedBumpers({ cardsOnly: true });
    expect(button("Pakai Kartu pagi")).toBeInTheDocument();
    expect(queryButton("Pakai Logo pembuka")).toBeNull();
    expect(screen.getByText("Bumper ini tidak bisa dibaca lagi.")).toBeInTheDocument();
  });

  it("shows card-specific empty and save-refusal copy when only videos are saved", async () => {
    have(saved({ id: "s-video", name: "Logo pembuka", bumper: VIDEO }));
    await openSavedBumpers({ cardsOnly: true, position: "intro", bumper: null });
    expect(screen.getByText("Belum ada kartu tersimpan untuk intro.")).toBeInTheDocument();
    expect(button("Simpan ke koleksi")).toBeDisabled();
    expect(button("Simpan ke koleksi")).toHaveAccessibleDescription("Pilih kartu dulu untuk disimpan ke koleksi.");
  });

  it("shows card-specific empty copy when nothing is saved", async () => {
    have();
    await openSavedBumpers({ cardsOnly: true, position: "intro" });
    expect(screen.getByText("Belum ada kartu tersimpan untuk intro.")).toBeInTheDocument();
  });

  it("forwards inClipOnly and calls onApply instead of dispatch for card suggestions", async () => {
    const dispatch = vi.fn();
    const onApply = vi.fn();
    const onDone = vi.fn();
    const { result } = renderHook(() =>
      useCardSuggestion({
        clipId: "c1",
        position: "intro",
        bumper: null,
        locked: false,
        dispatch,
        onDone,
        inClipOnly: true,
        onApply,
      }),
    );

    await act(async () => {
      await result.current.suggest({ kind: "preset", preset: "polaroid" });
    });
    expect(server.posts).toEqual(["POST /api/clips/c1/bumpers/intro/suggest"]);
    expect(server.bodies).toEqual([{ preset: "polaroid", current: null, in_clip_only: true }]);
    expect(onApply).toHaveBeenCalledWith(CARD);
    expect(dispatch).not.toHaveBeenCalled();
    expect(onDone).toHaveBeenCalledTimes(1);

    server.posts = [];
    server.bodies = [];
    await act(async () => {
      await result.current.suggest({ kind: "random" });
    });
    expect(server.posts).toEqual(["POST /api/clips/c1/bumpers/intro/random"]);
    expect(server.bodies).toEqual([{ current: null, in_clip_only: true }]);
    expect(onApply).toHaveBeenLastCalledWith({ ...CARD, preset: "majalah" });
    expect(dispatch).not.toHaveBeenCalled();
    expect(onDone).toHaveBeenCalledTimes(2);
  });

  it("falls back to dispatch when a saved suggestion returns a video even if onApply is provided", async () => {
    server.use = () => jsonResponse(VIDEO);
    const dispatch = vi.fn();
    const onApply = vi.fn();
    const onDone = vi.fn();
    const { result } = renderHook(() =>
      useCardSuggestion({
        clipId: "c1",
        position: "intro",
        bumper: null,
        locked: false,
        dispatch,
        onDone,
        onApply,
      }),
    );

    await act(async () => {
      await result.current.suggest({ kind: "saved", id: "s-video" });
    });
    expect(onApply).not.toHaveBeenCalled();
    expect(dispatch).toHaveBeenCalledWith({ type: "setBumper", position: "intro", bumper: VIDEO });
    expect(onDone).toHaveBeenCalledTimes(1);
  });

  it("accepts CoverPreview directly for CardPictures bumperPreview without casting", () => {
    const sampleCoverPreview: CoverPreview = {
      url: "/preview.jpg",
      text_covers_face: false,
      x: 0.5,
      focus_y: 0.5,
      can_move_x: true,
      can_move_y: false,
      pictures: [{ x: 0.5, focus_y: 0.4, can_move_x: true, can_move_y: true }],
    };
    const preview: CardPicturesProps["bumperPreview"] = sampleCoverPreview;
    expect(preview?.pictures).toHaveLength(1);
  });
});
