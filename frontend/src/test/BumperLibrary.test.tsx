import { fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CARD, FRAME, PREVIEW, TEASER, VIDEO } from "./bumperHelpers";
import { bumperServer, jsonResponse, openBumpers } from "./bumperPanel";
import { advance, button, candidate, errorResponse, frameOut, materials, press, queryButton } from "./coverHelpers";

let server: ReturnType<typeof bumperServer>;
const kinds = () => within(screen.getByRole("group", { name: "Jenis bumper" })).getAllByRole("button").map((b) => b.textContent);
const slide = (name: string, value: number) => {
  fireEvent.change(screen.getByRole("slider", { name }), { target: { value: String(value) } });
  fireEvent.blur(screen.getByRole("slider", { name }));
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

describe("opening the menu", () => {
  it("changes nothing and asks for nothing to be made", async () => {
    const { log } = await openBumpers();
    await advance(10_000);
    expect(log).toMatchObject({ bumpers: null, steps: 0 });
    expect(server.posts).toEqual([]);
    expect(screen.queryByRole("slider")).toBeNull();
  });

  it("is only for clips from one project", async () => {
    await openBumpers({ projectId: null });
    expect(screen.getByText("Bumper hanya bisa dipasang di klip dari satu project.")).toBeInTheDocument();
    expect(screen.queryAllByRole("button")).toEqual([]);
  });

  it("is switched off while the clip is locked", async () => {
    await openBumpers({ bumpers: { intro: CARD, outro: null }, locked: true });
    for (const control of [...screen.getAllByRole("button"), ...screen.getAllByRole("slider"), ...screen.getAllByRole("textbox")]) {
      expect(control).toBeDisabled();
    }
  });
});

describe("intro and outro", () => {
  it("say what they hold", async () => {
    const { undoTo } = await openBumpers({ bumpers: { intro: CARD, outro: null } });
    expect(button("Intro: Foto Penuh")).toHaveAttribute("aria-pressed", "true");
    expect(button("Outro: Tidak ada")).toHaveAttribute("aria-pressed", "false");
    undoTo({ intro: TEASER, outro: VIDEO });
    expect(button("Intro: Cuplikan")).toBeInTheDocument();
    expect(button("Outro: Video")).toBeInTheDocument();
  });

  it("offer the kinds that fit", async () => {
    await openBumpers();
    expect(kinds()).toEqual(["Tidak ada", "Kartu", "Video", "Cuplikan"]);
    expect(button("Tidak ada")).toHaveAttribute("aria-pressed", "true");
    await press("Outro: Tidak ada");
    expect(kinds()).toEqual(["Tidak ada", "Kartu", "Video"]);
  });
});

describe("the kind", () => {
  it("can be looked at without changing the clip", async () => {
    const { log } = await openBumpers({ bumpers: { intro: VIDEO, outro: null } });
    await press("Kartu");
    expect(button("Kartu")).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("radiogroup", { name: "Preset kartu" })).toBeInTheDocument();
    expect(log).toMatchObject({ bumpers: { intro: VIDEO }, steps: 0 });
  });

  it("is removed in one step, and brought back as it was", async () => {
    const { log } = await openBumpers({ bumpers: { intro: CARD, outro: VIDEO } });
    await press("Tidak ada");
    expect(log).toMatchObject({ bumpers: { intro: null, outro: VIDEO }, steps: 1 });
    await press("Kartu");
    expect(log).toMatchObject({ bumpers: { intro: CARD, outro: VIDEO }, steps: 2 });
  });

  it.each([
    ["choosing it again", async () => press("Kartu")],
    ["Undo", async (panel: Awaited<ReturnType<typeof openBumpers>>) => panel.undoTo({ intro: CARD, outro: null })],
  ])("shows the card that came back by %s, not what was looked at before", async (_name, bringBack) => {
    const panel = await openBumpers({ bumpers: { intro: CARD, outro: null }, playerTime: 3 });
    await press("Cuplikan");
    await press("Mulai dari posisi pemutar");
    await bringBack(panel);
    expect(panel.log.bumpers?.intro).toEqual(CARD);
    expect(button("Kartu")).toHaveAttribute("aria-pressed", "true");
  });

  it("follows the document again after Undo", async () => {
    const { undoTo } = await openBumpers({ bumpers: { intro: CARD, outro: null } });
    await press("Video");
    expect(button("Video")).toHaveAttribute("aria-pressed", "true");
    undoTo({ intro: TEASER, outro: null });
    expect(button("Cuplikan")).toHaveAttribute("aria-pressed", "true");
  });
});

describe("length and transition", () => {
  it.each([["intro", CARD, "3"], ["outro", { ...CARD, preset: "part_dua", duration: 3 }, "5"]] as const)(
    "of a card in the %s", async (position, card, longest) => {
      const { log } = await openBumpers({ position, bumpers: { intro: null, outro: null, [position]: card } });
      const slider = screen.getByRole("slider", { name: "Durasi" });
      expect(slider).toHaveAttribute("min", "1");
      expect(slider).toHaveAttribute("max", longest);
      expect(slider).toHaveAttribute("step", "0.1");
      slide("Durasi", 1.3);
      expect(log.bumpers?.[position]).toMatchObject({ duration: 1.3 });
      expect(log.steps).toBe(1);
      await press("Potong");
      expect(log.bumpers?.[position]).toMatchObject({ transition: "potong" });
      expect(button("Potong")).toHaveAttribute("aria-pressed", "true");
    });

  it("cannot be longer than the video, and moves the cut along", async () => {
    server.videos = [{ ...server.videos[0], duration_sec: 2.56 }];
    const { log } = await openBumpers({ bumpers: { intro: { ...VIDEO, duration: 1, trim_start: 1.4 }, outro: null } });
    expect(screen.getByRole("slider", { name: "Durasi" })).toHaveAttribute("max", "2.5");
    slide("Durasi", 2);
    expect(log.bumpers?.intro).toMatchObject({ duration: 2, trim_start: 0.56 });
    expect(log.steps).toBe(1);
  });

  it("a teaser is not longer than the clip", async () => {
    await openBumpers({ bumpers: { intro: { ...TEASER, duration: 1.2 }, outro: null }, pieces: [{ project_id: "p1", start: 10, end: 11.7 }] });
    expect(screen.getByRole("slider", { name: "Durasi" })).toHaveAttribute("max", "1.7");
  });

  it("are not there before something is chosen", async () => {
    await openBumpers();
    await press("Video");
    expect(screen.queryByRole("slider", { name: "Durasi" })).toBeNull();
    expect(queryButton("Memudar")).toBeNull();
  });
});

describe("the source label", () => {
  const style = { source_label: { timing: "outro" } };
  const note = "Belum ada kartu outro, jadi label tampil di akhir klip.";

  it("warns while there is no outro card to put it on", async () => {
    const { undoTo } = await openBumpers({ style, sourceLabelOn: true, position: "outro" });
    expect(screen.getByText(note)).toBeInTheDocument();
    undoTo({ intro: null, outro: { ...CARD, preset: "part_dua" } });
    expect(screen.queryByText(note)).toBeNull();
    undoTo({ intro: null, outro: VIDEO });
    expect(screen.getByText(note)).toBeInTheDocument();
  });

  it("does not warn when it is off or shown at another time", async () => {
    await openBumpers({ style, sourceLabelOn: false, position: "outro" });
    expect(screen.queryByText(note)).toBeNull();
  });
});

const BUMPER_CROP = { x0: 0.15, y0: 0.1, x1: 0.75, y1: 0.9 };
const FULL_CROP = { x0: 0, y0: 0, x1: 1, y1: 1 };

describe("bumper free crop, pin overlay, and needs_person preview (Task 6)", () => {
  it("pins a candidate frame via POST /cover/frames/pin and shows errors visibly", async () => {
    const item = candidate(12, { id: "b-cand", pinned: false });
    server.materials = materials({ frames: { ...materials().frames, items: [item] } });
    server.pinFrame = (body) => jsonResponse({ ...item, pinned: body.pinned });
    await openBumpers({ bumpers: { intro: CARD, outro: null } });

    await press("Sematkan frame 00:02");
    expect(server.posts).toContain("POST /api/clips/c1/cover/frames/pin");
    expect(button("Lepas sematan frame 00:02")).toHaveAttribute("aria-pressed", "true");

    server.pinFrame = () => errorResponse("Gagal menyimpan sematan.", 500);
    await press("Lepas sematan frame 00:02");
    expect(screen.getByRole("alert")).toHaveTextContent("Gagal menyimpan sematan.");
  });

  it("re-crops a trimmed bumper frame outside clip.pieces via POST /source and skips frames/save", async () => {
    const trimmedFrame = { ...FRAME, source_t: 5, crop: BUMPER_CROP };
    const { log } = await openBumpers({
      pieces: [{ project_id: "p1", start: 10, end: 40 }],
      bumpers: { intro: { ...CARD, pictures: [trimmedFrame] }, outro: null },
    });

    await press("Ubah area potong");
    expect(server.posts).toContain("POST /api/clips/c1/cover/source");
    const dialog = screen.getByRole("dialog", { name: "Atur Crop Gambar 1" });
    expect(within(dialog).getByText("Hasil Gambar 1")).toBeInTheDocument();
    expect(within(dialog).queryByRole("button", { name: "Ambil ulang detik pemutar" })).toBeNull();

    fireEvent.click(within(dialog).getByRole("button", { name: "Reset kotak" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Simpan" }));
    await advance(0);

    expect(server.posts).not.toContain("POST /api/clips/c1/cover/frames/save");
    expect(log.bumpers?.intro).toMatchObject({
      pictures: [{ kind: "frame", project_id: "p1", source_t: 5, crop: FULL_CROP }],
    });
    expect(log.steps).toBe(1);

    await press("Kembalikan framing otomatis");
    expect(log.bumpers?.intro).toMatchObject({
      pictures: [{ kind: "frame", project_id: "p1", source_t: 5, crop: null }],
    });
  });

  it("loads a hidden AssetBase directly and opens Modal v5 on own image pick without Ambil ulang", async () => {
    server.images = [{ id: "img-1", type: "image", url: "/img-1.png", name: "foto.png", width: 1080, height: 1080, hidden: false }];
    const { log } = await openBumpers({
      bumpers: {
        intro: {
          ...CARD,
          pictures: [{ kind: "asset", asset_id: "hidden-b1", x: null, focus_y: null, zoom: 1, crop: BUMPER_CROP }],
        },
        outro: null,
      },
    });

    await press("Ubah area potong");
    expect(server.posts).not.toContain("POST /api/clips/c1/cover/source");
    const dialog = screen.getByRole("dialog", { name: "Atur Crop Gambar 1" });
    expect(dialog.querySelector("img.cover-crop-source")).toHaveAttribute("src", "/api/assets/hidden-b1/file");
    fireEvent.click(within(dialog).getByRole("button", { name: "Batal" }));
    await advance(0);

    await press("Pakai gambar sendiri");
    expect(button("Pakai frame di posisi pemutar")).toBeEnabled();
    await press("foto.png");
    const ownDialog = screen.getByRole("dialog", { name: "Atur Crop Gambar 1" });
    expect(button("Pakai frame di posisi pemutar")).toBeDisabled();
    expect(button("Pakai gambar sendiri")).toBeDisabled();
    expect(within(ownDialog).queryByRole("button", { name: "Ambil ulang detik pemutar" })).toBeNull();
    fireEvent.click(within(ownDialog).getByRole("button", { name: "Simpan" }));
    await advance(0);
    expect(log.bumpers?.intro).toMatchObject({
      pictures: [{ kind: "asset", asset_id: "img-1", crop: FULL_CROP }],
    });
  });

  it("syncs debounced server preview on pointerup for needs_person presets (stiker_orang)", async () => {
    server.frame = () => jsonResponse(frameOut({ ...FRAME, source_t: 22, crop: BUMPER_CROP }));
    server.preview = () => jsonResponse({ ...PREVIEW, url: "/api/clips/c1/bumpers/preview/person-preview" });
    await openBumpers({
      bumpers: { intro: { ...CARD, preset: "stiker_orang", pictures: [FRAME] }, outro: null },
      playerTime: 12,
    });

    await press("Pakai frame di posisi pemutar");
    const dialog = screen.getByRole("dialog", { name: "Atur Crop Gambar 1" });
    const beforeCalls = server.posts.filter((p) => p.endsWith("/bumpers/intro/preview")).length;
    fireEvent.click(within(dialog).getByRole("button", { name: "Reset kotak" }));
    await advance(400);

    const afterCalls = server.posts.filter((p) => p.endsWith("/bumpers/intro/preview")).length;
    expect(afterCalls).toBeGreaterThan(beforeCalls);
    expect(within(dialog).getByAltText("Pratinjau kartu penuh")).toHaveAttribute(
      "src",
      "/api/clips/c1/bumpers/preview/person-preview",
    );
  });
});
