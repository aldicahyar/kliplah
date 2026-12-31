import { fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SavedBumperPreset } from "../api/bumperPresets";
import type { CoverPreview } from "../api/cover";
import type { CardBumper } from "../editor/bumper/bumperDoc";
import { cardBumperToCover } from "../editor/cover/coverCard";
import { isCardCover, type CardCoverSpec } from "../editor/cover/coverDoc";
import { later } from "./bumperPanel";
import {
  COVER, FRAME_BASE, PIECES, PREVIEW, advance, button, candidate, coverBase, coverServer, errorResponse, jsonResponse,
  materials, openPanel, press, queryButton,
} from "./coverHelpers";
import { capsule, queryCapsule } from "./noticeHarness";

const IDLE = materials();
const FRAMES = { ...IDLE.frames, updated_at: "2026-12-29T10:00:00Z", items: [candidate(12), candidate(15.5)] };
const RUNNING = { ...IDLE.frames, state: "running" as const };
const TEXTS = {
  ...IDLE.texts, updated_at: "2026-12-29T10:00:00Z", main: ["PIKIR TIGA KALI", "JANGAN MENYERAH"], small: ["Kata Budi"], note: null,
};

let server: ReturnType<typeof coverServer>;
const alertText = () => screen.queryAllByRole("alert").map((el) => el.textContent).join(" ");
const statusText = () => screen.getAllByRole("status").map((el) => el.textContent).join(" ");
const field = (name: string) => screen.getByRole("textbox", { name });
const type = (name: string, value: string) => fireEvent.change(field(name), { target: { value } });

beforeEach(() => {
  vi.useFakeTimers();
  server = coverServer();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("finding frames", () => {
  it("only asks what is there when the menu opens", async () => {
    await openPanel({ cover: null });
    await advance(10_000);
    expect(server.calls).toEqual(["GET "]);
    expect(button("Cari frame")).toBeEnabled();
    expect(button("Pakai frame di posisi pemutar")).toBeEnabled();
  });

  it("says that it is searching, then shows what it found", async () => {
    server.start = () => jsonResponse(materials({ frames: RUNNING }), 202);
    await openPanel({ cover: null });
    server.materials = () => jsonResponse(materials({ frames: FRAMES }));
    await press("Cari frame");
    expect(server.calls).toContain("POST /frames");
    expect(statusText()).toContain("Mencari frame...");
    expect(button("Cari frame")).toBeDisabled();
    await advance(1000);
    expect(statusText()).not.toContain("Mencari frame...");
    expect(button("Cari frame lain")).toBeEnabled();
    expect(button("Frame 00:02")).toBeEnabled();
  });

  it("shows why it failed and can be tried again", async () => {
    server.materials = () =>
      jsonResponse(materials({ frames: { ...IDLE.frames, state: "failed", message: "Pencarian frame gagal. Coba lagi." } }));
    await openPanel();
    expect(alertText()).toBe("Pencarian frame gagal. Coba lagi.");
    expect(button("Cari frame")).toBeEnabled();
  });

  it("shows why it could not start", async () => {
    server.start = () => errorResponse("Klip sedang dirender.");
    await openPanel();
    await press("Cari frame");
    expect(alertText()).toBe("Klip sedang dirender.");
    expect(button("Cari frame")).toBeEnabled();
  });

  it("a job that vanished says so", async () => {
    const working = materials({
      frames: { ...FRAMES, state: "running" }, texts: { ...TEXTS, state: "running" }, image_prompt: { ...IDLE.image_prompt, state: "running" },
    });
    server.materials = () => jsonResponse(working);
    await openPanel();
    await press("Pakai gambar sendiri");
    expect(screen.queryAllByRole("alert")).toEqual([]);
    server.materials = () => jsonResponse(materials({ frames: FRAMES, texts: TEXTS }));
    await advance(1000);
    expect(alertText()).toBe("Pencarian terhenti. Coba lagi. Penulisan terhenti. Coba lagi. Penulisan terhenti. Coba lagi.");
    server.start = () => jsonResponse(working, 202);
    await press("Cari frame lain");
    expect(alertText()).toBe("");
  });

  it("an error of the server shows and leaves the buttons usable, also in the middle of a search", async () => {
    server.materials = () => jsonResponse(materials({ frames: RUNNING }));
    await openPanel();
    expect(button("Cari frame")).toBeDisabled();
    server.materials = () => errorResponse("Server sedang dimulai ulang.", 503);
    await advance(1000);
    expect(alertText()).toBe("Server sedang dimulai ulang.");
    expect(button("Cari frame")).toBeEnabled();
    expect(statusText()).not.toContain("Mencari frame...");
  });
});

describe("candidates", () => {
  beforeEach(() => {
    server.materials = () => jsonResponse(materials({ frames: { ...FRAMES, items: [candidate(12), candidate(15.5), candidate(99)] } }));
  });

  it("are named after their time in the clip and placed as the server says", async () => {
    await openPanel({ aspect: "9:16" });
    const frames = within(screen.getByRole("group", { name: "Pilihan frame" })).getAllByRole("button");
    expect(frames.map((el) => el.getAttribute("aria-label"))).toEqual(["Frame 00:02", "Frame 00:05"]);
    expect(frames.map((el) => el.getAttribute("aria-pressed"))).toEqual(["true", "false"]);
    const picture = frames[0].querySelector("img");
    expect(picture).toHaveAttribute("src", candidate(12).url);
    expect(picture?.style.objectPosition).toBe("25% 50%");
    expect(picture?.style.aspectRatio).toBe("1080 / 1920");
  });

  it("one step puts the frame into the cover and shows it", async () => {
    const written = { ...COVER, text: "PIKIR", dim: 40 };
    const { log } = await openPanel({ cover: written });
    await press("Frame 00:05");
    expect(log.cover).toEqual({ ...written, base: { ...FRAME_BASE, source_t: 15.5 } });
    expect(log.steps).toBe(1);
    expect(log.onShowCover).toHaveBeenCalledTimes(1);
  });

  it("the one in use keeps its framing and is only shown", async () => {
    const framed = { ...COVER, base: { ...FRAME_BASE, x: 0.9, zoom: 2 } };
    const { log } = await openPanel({ cover: framed });
    await press("Frame 00:02");
    expect(log.cover).toEqual(framed);
    expect(log.steps).toBe(0);
    expect(log.onShowCover).toHaveBeenCalledTimes(1);
  });

  it("are asked for again when the clip was saved, for their place in a new ratio", async () => {
    const { change } = await openPanel();
    server.materials = () => jsonResponse(materials({ frames: { ...FRAMES, items: [candidate(12, { object_x: 0, object_y: 1 })] } }));
    await change({ updatedAt: "2026-12-29T10:05:00Z" });
    expect(button("Frame 00:02").querySelector("img")?.style.objectPosition).toBe("0% 100%");
    expect(server.calls).toEqual(["GET ", "GET "]);
  });
});

describe("frame at the playhead", () => {
  it("uses the moment of the click and lands in the cover as it is by then", async () => {
    let answer: (response: Response) => void = () => {};
    server.frame = () => new Promise((resolve) => (answer = resolve));
    const { log, change } = await openPanel({ playerTime: 3.5 });
    await press("Pakai frame di posisi pemutar");
    expect(server.bodies).toEqual([{ at: 3.5 }]);
    expect(statusText()).toContain("Menyiapkan frame...");
    expect(button("Pakai frame di posisi pemutar")).toBeDisabled();
    await change({ playerTime: 9 });
    type("Teks utama", "SAMBIL MENUNGGU");
    answer(jsonResponse({ ...FRAME_BASE, source_t: 13.5 }));
    await advance(0);
    expect(log.cover).toMatchObject({ text: "SAMBIL MENUNGGU", base: { source_t: 13.5 } });
    expect(log.onShowCover).toHaveBeenCalledTimes(1);
  });

  it("is dropped when another clip was opened meanwhile", async () => {
    let answer: (response: Response) => void = () => {};
    server.frame = () => new Promise((resolve) => (answer = resolve));
    const { log, change } = await openPanel();
    await press("Pakai frame di posisi pemutar");
    await change({ clipId: "c2" });
    answer(jsonResponse({ ...FRAME_BASE, source_t: 13.5 }));
    await advance(0);
    expect(log.cover).toEqual(COVER);
    expect(log.onShowCover).not.toHaveBeenCalled();
  });

  it("shows why it failed", async () => {
    server.frame = () => errorResponse("Video sumber tidak ditemukan.", 404);
    await openPanel();
    await press("Pakai frame di posisi pemutar");
    expect(alertText()).toBe("Video sumber tidak ditemukan.");
  });
});

describe("own picture", () => {
  beforeEach(() => {
    server.assets = [{ id: "a1", type: "image", url: "/a1.png", name: "kota.png", hidden: false }];
  });

  it("picks one of the uploads", async () => {
    const { log } = await openPanel({ cover: null });
    expect(screen.queryByText("Unggahan saya")).toBeNull();
    await press("Pakai gambar sendiri");
    expect(button("Pakai gambar sendiri")).toHaveAttribute("aria-expanded", "true");
    await press("kota.png");
    expect(coverBase(log.cover)).toEqual({ kind: "asset", asset_id: "a1", x: null, focus_y: null, zoom: 1 });
    expect(button("kota.png")).toHaveAttribute("aria-pressed", "true");
    expect(log.onShowCover).toHaveBeenCalledTimes(1);
  });

  const upload = async (file: File) => {
    fireEvent.change(screen.getByLabelText("Unggah gambar"), { target: { files: [file] } });
    await advance(0);
  };

  it("uses a new upload at once", async () => {
    const { log } = await openPanel({ cover: null });
    await press("Pakai gambar sendiri");
    await upload(new File(["x"], "baru.png", { type: "image/png" }));
    expect(coverBase(log.cover)).toEqual({ kind: "asset", asset_id: "new", x: null, focus_y: null, zoom: 1 });
    expect(log.steps).toBe(1);
  });

  it("uses an upload that ends after the part was folded", async () => {
    let answer: (response: Response) => void = () => {};
    server.upload = () => new Promise<Response>((resolve) => { answer = resolve; });
    const { log } = await openPanel({ cover: null });
    await press("Pakai gambar sendiri");
    await upload(new File(["x"], "baru.png", { type: "image/png" }));
    await press("Pakai gambar sendiri");
    answer(jsonResponse({ id: "new", type: "image", url: "/new.png", name: "baru.png", hidden: false }, 201));
    await advance(0);
    expect(coverBase(log.cover)).toMatchObject({ kind: "asset", asset_id: "new" });
  });

  it("refuses a file that is too large and shows why the server refused one", async () => {
    server.upload = () => errorResponse("Berkas bukan gambar.", 422);
    await openPanel({ cover: null });
    await press("Pakai gambar sendiri");
    const large = new File(["x"], "besar.png", { type: "image/png" });
    Object.defineProperty(large, "size", { value: 5 * 1024 * 1024 + 1 });
    await upload(large);
    expect(alertText()).toBe("Ukuran berkas maksimal 5 MB.");
    await upload(new File(["x"], "bukan.png", { type: "image/png" }));
    expect(alertText()).toBe("Berkas bukan gambar.");
  });

  it("writes a prompt for a picture service and copies it", async () => {
    const writeText = vi.fn(async () => {});
    vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
    server.start = () => jsonResponse(materials({ image_prompt: { ...IDLE.image_prompt, state: "running" } }), 202);
    await openPanel({ cover: null });
    await press("Pakai gambar sendiri");
    server.materials = () =>
      jsonResponse(materials({ image_prompt: { ...IDLE.image_prompt, updated_at: "2026-12-29T10:00:00Z", text: "An empty street at dawn" } }));
    await press("Buat prompt sampul");
    expect(server.calls).toContain("POST /image-prompt");
    expect(statusText()).toContain("AI sedang menulis.");
    await advance(1000);
    expect(field("Prompt gambar")).toHaveValue("An empty street at dawn");
    expect(field("Prompt gambar")).toHaveAttribute("readonly");
    expect(screen.getByText("Tempel di layanan gambar pilihan Anda, lalu unggah hasilnya di sini.")).toBeInTheDocument();
    await press("Salin");
    expect(writeText).toHaveBeenCalledWith("An empty street at dawn");
    expect(within(capsule()).getByText("Prompt disalin.")).toBeInTheDocument();
  });

  it("says when copying failed", async () => {
    vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText: () => Promise.reject(new Error("no")) } });
    server.materials = () => jsonResponse(materials({ image_prompt: { ...IDLE.image_prompt, text: "A street" } }));
    await openPanel();
    await press("Pakai gambar sendiri");
    await press("Salin");
    expect(alertText()).toBe("Prompt gagal disalin. Pilih teksnya, lalu salin sendiri.");
    expect(queryCapsule()).toBeNull();
  });
});

describe("texts", () => {
  beforeEach(() => {
    server.materials = () => jsonResponse(materials({ texts: TEXTS }));
  });

  it("wait for a picture, but AI may already write", async () => {
    await openPanel({ cover: null });
    expect(screen.getByText("Pilih gambar dulu.")).toBeInTheDocument();
    for (const name of ["Teks utama", "Teks kecil"]) expect(field(name)).toBeDisabled();
    expect(button("PIKIR TIGA KALI")).toBeDisabled();
    expect(button("Teks baru")).toBeEnabled();
  });

  it("never fill the cover by themselves; picking one is a step of its own", async () => {
    const { log } = await openPanel();
    expect(log.cover).toEqual(COVER);
    await press("JANGAN MENYERAH");
    await press("Kata Budi");
    expect(log.cover).toMatchObject({ text: "JANGAN MENYERAH", small_text: "Kata Budi" });
    expect(button("JANGAN MENYERAH")).toHaveAttribute("aria-pressed", "true");
    expect(log.steps).toBe(2);
  });

  it("finished AI texts do not touch the field", async () => {
    server.materials = () => jsonResponse(IDLE);
    server.start = () => jsonResponse(materials({ texts: { ...IDLE.texts, state: "running" } }), 202);
    const { log } = await openPanel();
    await press("Buat teks dengan AI");
    expect(statusText()).toContain("AI sedang menulis. Biasanya sekitar 1 menit, bisa lebih lama saat komputer sibuk.");
    type("Teks utama", "TULISAN SAYA");
    server.materials = () => jsonResponse(materials({ texts: { ...TEXTS, note: "AI tidak berhasil, ini dari hook." } }));
    await advance(1000);
    expect(button("PIKIR TIGA KALI")).toBeEnabled();
    expect(screen.getByText("AI tidak berhasil, ini dari hook.")).toBeInTheDocument();
    expect(field("Teks utama")).toHaveValue("TULISAN SAYA");
    expect(log.cover?.text).toBe("TULISAN SAYA");
  });

  it("typing is one step, saved on leaving the field", async () => {
    const { log } = await openPanel();
    type("Teks utama", "P");
    type("Teks utama", "PIKIR");
    expect(log).toMatchObject({ steps: 0, cover: { text: "PIKIR" } });
    fireEvent.blur(field("Teks utama"));
    expect(log.steps).toBe(1);
    type("Teks kecil", "Kata Budi");
    fireEvent.blur(field("Teks kecil"));
    expect(log).toMatchObject({ steps: 2, cover: { small_text: "Kata Budi" } });
    expect(field("Teks utama")).toHaveAttribute("maxlength", "40");
    expect(field("Teks kecil")).toHaveAttribute("maxlength", "50");
  });

  it("keeps typing when the panel closes", async () => {
    const { log, change } = await openPanel();
    type("Teks utama", "BELUM SELESAI");
    expect(log.flushNow).not.toHaveBeenCalled();
    await change({ open: false });
    expect(log).toMatchObject({ steps: 1, cover: { text: "BELUM SELESAI" } });
    // The editor may be closing too: it has saved already, and waiting would lose the text with the tab.
    expect(log.flushNow).toHaveBeenCalledTimes(1);
  });
});

describe("the cover as a whole", () => {
  it("warns when its moment was trimmed away and keeps the words", async () => {
    const words = { ...COVER, text: "PIKIR" };
    await openPanel({ cover: words, pieces: [{ ...PIECES[0], start: 13 }], coverPreview: null });
    expect(screen.getByText("Momen sampul sudah terpangkas dari klip. Pilih frame lagi.")).toBeInTheDocument();
    expect(field("Teks utama")).toHaveValue("PIKIR");
  });

  it("goes away in one step", async () => {
    const { log } = await openPanel();
    await press("Hapus sampul");
    expect(log).toMatchObject({ cover: null, steps: 1 });
    expect(queryButton("Hapus sampul")).toBeNull();
  });

  it("cannot be changed while the clip is locked", async () => {
    server.materials = () => jsonResponse(materials({ frames: FRAMES, texts: TEXTS }));
    await openPanel({ locked: true });
    const controls = [...screen.getAllByRole("button"), ...screen.getAllByRole("textbox"), ...screen.getAllByRole("slider"), ...screen.getAllByRole("checkbox")];
    expect(controls.length).toBeGreaterThan(15);
    for (const control of controls) expect(control).toBeDisabled();
  });
});

const CARD_BASE = { kind: "frame", project_id: "p1", source_t: 12, face: null, x: null, focus_y: null, zoom: 1 } as const;
const CARD_BUMPER: CardBumper = {
  kind: "kartu",
  preset: "foto_penuh",
  pictures: [CARD_BASE],
  text: "PIKIR TIGA KALI",
  small_text: "Kata Budi",
  font_family: null,
  color: null,
  accent_color: null,
  accent_word: null,
  show_logo: false,
  duration: 2,
  transition: "fade",
  sound: null,
};
const CARD_COVER: CardCoverSpec = cardBumperToCover(CARD_BUMPER, false);
const TWO_PIC_COVER: CardCoverSpec = {
  ...CARD_COVER,
  preset: "belah_dua",
  pictures: [CARD_BASE, { ...CARD_BASE, source_t: 20 }],
};
const CARD_PREVIEW: CoverPreview = {
  ...PREVIEW,
  pictures: [
    { x: 0.25, focus_y: 0.5, can_move_x: true, can_move_y: true },
    { x: 0.75, focus_y: 0.2, can_move_x: true, can_move_y: true },
  ],
};

function savedCard(overrides: Partial<SavedBumperPreset> = {}): SavedBumperPreset {
  const { pictures: _pictures, ...look } = CARD_BUMPER;
  return {
    id: "s-card",
    name: "Kartu Koleksi",
    position: "intro",
    bumper: { ...look, text: "", pictures: [null] },
    problem: null,
    created_at: "2026-12-30T09:00:00Z",
    updated_at: "2026-12-30T09:00:00Z",
    ...overrides,
  };
}

function savedVideo(overrides: Partial<SavedBumperPreset> = {}): SavedBumperPreset {
  return {
    id: "s-video",
    name: "Video Koleksi",
    position: "intro",
    bumper: {
      kind: "video", asset_id: "v1", trim_start: 0, volume: 0, x: 0.5, focus_y: 0.5, duration: 2, transition: "fade",
    },
    problem: null,
    created_at: "2026-12-30T09:00:00Z",
    updated_at: "2026-12-30T09:00:00Z",
    ...overrides,
  };
}

type CardReply = Response | Promise<Response>;

interface CardServerState {
  materials: ReturnType<typeof materials>;
  presets: SavedBumperPreset[];
  suggest: () => CardReply;
  random: () => CardReply;
  fromSaved: () => CardReply;
  createPreset: () => CardReply;
  frame: () => CardReply;
}

function cardServer() {
  const calls: Array<{ method: string; path: string; body: unknown }> = [];
  const state: CardServerState = {
    materials: materials(),
    presets: [savedCard(), savedVideo()],
    suggest: () => jsonResponse(CARD_BUMPER),
    random: () => jsonResponse({ ...CARD_BUMPER, preset: "majalah" }),
    fromSaved: () => jsonResponse(CARD_BUMPER),
    createPreset: () => jsonResponse(savedCard({ id: "s-new", name: "Baru" }), 201),
    frame: () => jsonResponse({ ...CARD_BASE, source_t: 18 }),
  };
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const path = String(input);
    const method = init?.method ?? "GET";
    const body: unknown = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
    calls.push({ method, path, body });
    if (path === "/api/bumper-presets") {
      return method === "POST" ? state.createPreset() : jsonResponse({ presets: state.presets });
    }
    if (path.endsWith("/bumpers/intro/suggest")) return state.suggest();
    if (path.endsWith("/bumpers/intro/random")) return state.random();
    if (path.endsWith("/bumpers/intro/from-saved")) return state.fromSaved();
    if (path.endsWith("/cover/frame")) return state.frame();
    if (path.endsWith("/cover")) return jsonResponse(state.materials);
    if (path.startsWith("/api/assets")) return jsonResponse({ assets: [] });
    return jsonResponse({ fonts: [] });
  });
  return { calls, state };
}

const toggle = (name: string) => screen.getByRole("checkbox", { name });
const modeButton = (name: string) => within(screen.getByRole("group", { name: "Mode sampul" })).getByRole("button", { name });
const expectNoBumperTiming = (cover: unknown) => {
  expect(cover).not.toHaveProperty("duration");
  expect(cover).not.toHaveProperty("transition");
  expect(cover).not.toHaveProperty("sound");
};

describe("card cover mode", () => {
  it("switches from Klasik to Kartu without dispatching and explains the active classic cover", async () => {
    cardServer();
    const { log } = await openPanel({ cover: COVER });
    expect(modeButton("Klasik")).toHaveAttribute("aria-pressed", "true");
    expect(screen.getAllByRole("checkbox", { name: "Tempel di awal video" })).toHaveLength(1);

    fireEvent.click(modeButton("Kartu"));
    await advance(0);
    expect(modeButton("Kartu")).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByText("Sampul aktif saat ini masih memakai mode Klasik. Pilih preset untuk mengganti.")).toBeInTheDocument();
    expect(log).toMatchObject({ steps: 0, cover: COVER });

    fireEvent.click(modeButton("Klasik"));
    await advance(0);
    expect(log).toMatchObject({ steps: 0, cover: COVER });
  });

  it("switches from Kartu to Klasik without dispatching and keeps classic fields disabled", async () => {
    cardServer();
    const { log } = await openPanel({ cover: CARD_COVER });
    expect(modeButton("Kartu")).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(modeButton("Klasik"));
    await advance(0);
    expect(screen.getByText("Sampul aktif saat ini masih memakai mode Kartu. Pilih frame atau unggah gambar untuk mengganti.")).toBeInTheDocument();
    expect(log).toMatchObject({ steps: 0, cover: CARD_COVER });
    expect(field("Teks utama")).toBeDisabled();
    expect(field("Teks utama")).toHaveValue("");
  });

  it("replaces an active card cover with a classic cover when picking a frame in Klasik mode", async () => {
    const api = cardServer();
    api.state.materials = materials({
      frames: { ...IDLE.frames, updated_at: "2026-12-29T10:00:00Z", items: [candidate(15.5)] },
    });
    const { log } = await openPanel({ cover: { ...CARD_COVER, first_frame: true } });
    fireEvent.click(modeButton("Klasik"));
    await advance(0);

    await press("Frame 00:05");
    expect(isCardCover(log.cover)).toBe(false);
    expect(log.cover).toMatchObject({
      base: { ...FRAME_BASE, source_t: 15.5 },
      first_frame: true,
    });
    expect(log.steps).toBe(1);
    expect(log.onShowCover).toHaveBeenCalledTimes(1);
  });

  it("preserves latest first_frame when replacing an active card cover with an async playhead frame", async () => {
    const api = cardServer();
    const reply = later();
    api.state.frame = () => reply.reply;
    const { log } = await openPanel({ cover: { ...CARD_COVER, first_frame: false } });
    fireEvent.click(modeButton("Klasik"));
    await advance(0);

    await press("Pakai frame di posisi pemutar");
    fireEvent.click(toggle("Tempel di awal video"));
    expect(log.cover).toMatchObject({ kind: "kartu", first_frame: true });

    await reply.answer(jsonResponse({ ...FRAME_BASE, source_t: 18 }));
    await advance(0);
    expect(isCardCover(log.cover)).toBe(false);
    expect(log.cover).toMatchObject({
      base: { ...FRAME_BASE, source_t: 18 },
      first_frame: true,
    });
  });

  it("picks preset, random, and saved card via intro endpoints with in_clip_only and omits outro/video items", async () => {
    const api = cardServer();
    const { log } = await openPanel({ cover: null });
    fireEvent.click(modeButton("Kartu"));
    await advance(0);

    const gallery = screen.getByRole("radiogroup", { name: "Preset kartu" });
    expect(within(gallery).getByRole("radio", { name: "Foto Penuh" })).toBeInTheDocument();
    for (const outro of ["Tonton Lengkapnya", "Part 2", "Kumpulan Momen"]) {
      expect(within(gallery).queryByRole("radio", { name: outro })).toBeNull();
    }

    const savedList = screen.getByRole("list", { name: "Bumper tersimpan" });
    expect(within(savedList).getByText("Kartu Koleksi")).toBeInTheDocument();
    expect(within(savedList).queryByText("Video Koleksi")).toBeNull();

    fireEvent.click(within(gallery).getByRole("radio", { name: "Foto Penuh" }));
    await advance(0);
    const suggestCall = api.calls.find((call) => call.path.endsWith("/bumpers/intro/suggest"));
    expect(suggestCall?.body).toEqual({ preset: "foto_penuh", current: null, in_clip_only: true });
    expect(isCardCover(log.cover)).toBe(true);
    expectNoBumperTiming(log.cover);
    expect(log.onShowCover).toHaveBeenCalledTimes(1);

    await press("Acak");
    const randomCall = api.calls.find((call) => call.path.endsWith("/bumpers/intro/random"));
    expect(randomCall?.body).toMatchObject({ in_clip_only: true });
    expect(log.cover).toMatchObject({ kind: "kartu", preset: "majalah" });
    expectNoBumperTiming(log.cover);

    api.state.fromSaved = () => jsonResponse({ ...CARD_BUMPER, preset: "polaroid" });
    await press("Pakai Kartu Koleksi");
    const savedCall = api.calls.find((call) => call.path.endsWith("/bumpers/intro/from-saved"));
    expect(savedCall?.body).toEqual({ preset_id: "s-card" });
    expect(log.cover).toMatchObject({ kind: "kartu", preset: "polaroid" });
    expectNoBumperTiming(log.cover);
  });

  it("ignores an unexpected video payload returned from from-saved", async () => {
    const api = cardServer();
    api.state.fromSaved = () => jsonResponse({
      kind: "video", asset_id: "v1", trim_start: 0, volume: 0, x: 0.5, focus_y: 0.5, duration: 2, transition: "fade",
    });
    const { log } = await openPanel({ cover: null });
    fireEvent.click(modeButton("Kartu"));
    await advance(0);
    await press("Pakai Kartu Koleksi");
    expect(log.cover).toBeNull();
    expect(log.steps).toBe(0);
  });

  it("preserves first_frame toggled while a card suggestion request is pending", async () => {
    const api = cardServer();
    const reply = later();
    api.state.suggest = () => reply.reply;
    const { log } = await openPanel({ cover: { ...CARD_COVER, first_frame: false } });

    const gallery = screen.getByRole("radiogroup", { name: "Preset kartu" });
    fireEvent.click(within(gallery).getByRole("radio", { name: "Majalah" }));
    await advance(0);

    fireEvent.click(toggle("Tempel di awal video"));
    expect(log.cover).toMatchObject({ kind: "kartu", first_frame: true });

    await reply.answer(jsonResponse({ ...CARD_BUMPER, preset: "majalah" }));
    await advance(0);
    expect(log.cover).toMatchObject({ kind: "kartu", preset: "majalah", first_frame: true });
    expectNoBumperTiming(log.cover);
  });

  it("shows compilation fallback in Kartu mode while Klasik stays usable", async () => {
    cardServer();
    await openPanel({ projectId: null, cover: COVER });
    expect(button("Cari frame")).toBeEnabled();
    fireEvent.click(modeButton("Kartu"));
    await advance(0);
    expect(screen.getByText("Sampul kartu hanya bisa dipakai di klip dari satu project.")).toBeInTheDocument();
    expect(screen.queryByRole("radiogroup", { name: "Preset kartu" })).toBeNull();
    expect(queryButton("Acak")).toBeNull();
  });

  it("shows shared output controls for active card covers", async () => {
    cardServer();
    const ok = await openPanel({ cover: CARD_COVER });
    expect(button("Unduh sampul")).toBeInTheDocument();
    expect(button("Hapus sampul")).toBeInTheDocument();
    fireEvent.click(toggle("Tempel di awal video"));
    expect(ok.log.cover).toMatchObject({ kind: "kartu", first_frame: true });
  });

  it("hides download and shows status banner on needs_frame for card covers", async () => {
    cardServer();
    await openPanel({
      cover: CARD_COVER,
      pieces: [{ ...PIECES[0], start: 13 }],
      coverPreview: null,
    });
    expect(screen.getByText("Momen sampul sudah terpangkas dari klip. Pilih frame lagi.")).toBeInTheDocument();
    expect(queryButton("Unduh sampul")).toBeNull();
    expect(toggle("Tempel di awal video")).toBeInTheDocument();
    expect(button("Hapus sampul")).toBeInTheDocument();
  });

  it("edits card text, accent word, colors, font, logo, and framing via the card cover adapter", async () => {
    const api = cardServer();
    api.state.materials = materials({
      frames: { ...IDLE.frames, updated_at: "2026-12-29T10:00:00Z", items: [candidate(15.5)] },
    });
    const { log } = await openPanel({
      cover: TWO_PIC_COVER,
      coverPreview: CARD_PREVIEW,
      style: { logo: { asset_id: "l1", size: 160, enabled: false } },
    });

    const sliders = () => ({
      x: screen.getByRole("slider", { name: "Kiri-kanan" }),
      y: screen.getByRole("slider", { name: "Atas-bawah" }),
    });
    await press("Gambar 2");
    expect(sliders().x).toHaveValue("75");
    expect(sliders().y).toHaveValue("20");
    fireEvent.change(sliders().x, { target: { value: "60" } });
    fireEvent.blur(sliders().x);
    await press("Frame 00:05");
    expect(log.cover).toMatchObject({
      kind: "kartu",
      pictures: [CARD_BASE, { ...FRAME_BASE, source_t: 15.5 }],
    });

    type("Teks utama", "JUDUL BARU KEREN");
    fireEvent.blur(field("Teks utama"));
    type("Teks kecil", "Subjudul");
    fireEvent.blur(field("Teks kecil"));
    await press("BARU");
    fireEvent.change(screen.getByLabelText("Warna utama"), { target: { value: "#112233" } });
    fireEvent.blur(screen.getByLabelText("Warna utama"));
    await press("Jenis huruf: Anton");
    fireEvent.click(screen.getByRole("radio", { name: "Poppins Black" }));
    fireEvent.click(toggle("Logo"));

    expect(log.cover).toMatchObject({
      kind: "kartu",
      text: "JUDUL BARU KEREN",
      small_text: "Subjudul",
      accent_word: 1,
      color: "#112233",
      font_family: "Poppins Black",
      show_logo: true,
    });
    expectNoBumperTiming(log.cover);
  });

  it("flushes typing and converts the active card cover when saving to Koleksi saya", async () => {
    const api = cardServer();
    const { log } = await openPanel({ cover: CARD_COVER });
    await press("Simpan ke koleksi");
    fireEvent.change(screen.getByRole("textbox", { name: "Nama preset" }), { target: { value: "Favorit" } });
    await press("Simpan");
    expect(log.flushNow).toHaveBeenCalledTimes(1);
    const saveCall = api.calls.find((call) => call.method === "POST" && call.path === "/api/bumper-presets");
    expect(saveCall?.body).toMatchObject({
      name: "Favorit",
      position: "intro",
      bumper: { kind: "kartu", preset: "foto_penuh", duration: 2, transition: "fade", sound: null },
    });
  });
});
