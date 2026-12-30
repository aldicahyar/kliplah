import { fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CARD, PREVIEW, VIDEO } from "./bumperHelpers";
import { bumperServer, errorResponse, later, jsonResponse, openBumpers, VIDEO_ASSET } from "./bumperPanel";
import { advance, button, press, queryButton } from "./coverHelpers";
import { capsule } from "./noticeHarness";

let server: ReturnType<typeof bumperServer>;
const slider = (name: string) => screen.getByRole("slider", { name });
const slide = (name: string, value: number) => {
  fireEvent.change(slider(name), { target: { value: String(value) } });
  fireEvent.blur(slider(name));
};
const chooseFile = (size = 10) => {
  const file = new File(["x"], "baru.mp4", { type: "video/mp4" });
  Object.defineProperty(file, "size", { value: size });
  fireEvent.change(screen.getByLabelText("Unggah video"), { target: { files: [file] } });
};
const MB = 1024 * 1024;

beforeEach(() => {
  vi.useFakeTimers();
  server = bumperServer();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("choosing a video", () => {
  it("says so when there is none", async () => {
    server.videos = [];
    await openBumpers();
    await press("Video");
    expect(screen.getByText("Belum ada video. Unggah MP4, MOV, atau WEBM, paling lama 30 detik.")).toBeInTheDocument();
  });

  it.each([
    ["intro", 6.26, { duration: 3, volume: 0 }],
    ["outro", 6.26, { duration: 5, volume: 100 }],
    ["outro", 2.57, { duration: 2.5, volume: 100 }],
    ["outro", 0.967, { duration: 1, volume: 100 }],
  ] as const)("takes as much of it as fits in the %s: %s s", async (position, length, expected) => {
    server.videos = [{ ...VIDEO_ASSET, duration_sec: length }];
    const { log } = await openBumpers({ position });
    await press("Video");
    await press("Pakai pembuka");
    expect(log.bumpers?.[position]).toEqual({ ...VIDEO, ...expected });
    expect(log.steps).toBe(1);
    expect(log.onShowBumper).toHaveBeenCalled();
  });

  it("does not throw away the settings of the one in use", async () => {
    const { log } = await openBumpers({ bumpers: { intro: { ...VIDEO, trim_start: 2 }, outro: null } });
    await press("Pakai pembuka");
    expect(log).toMatchObject({ bumpers: { intro: { trim_start: 2 } }, steps: 0 });
  });
});

describe("uploading", () => {
  it("tells that it takes a while, then uses the video", async () => {
    const waiting = later();
    server.upload = () => waiting.reply;
    const { log } = await openBumpers();
    await press("Video");
    chooseFile();
    await advance(0);
    expect(screen.getByText("Mengunggah dan menyiapkan video...")).toHaveAttribute("role", "status");
    await waiting.answer(jsonResponse({ ...VIDEO_ASSET, id: "new" }, 201));
    await advance(0);
    expect(log.bumpers?.intro).toMatchObject({ kind: "video", asset_id: "new" });
    expect(screen.queryByText("Mengunggah dan menyiapkan video...")).toBeNull();
  });

  it("refuses what is too large before sending it", async () => {
    await openBumpers();
    await press("Video");
    chooseFile(100 * MB + 1);
    await advance(0);
    expect(screen.getByRole("alert")).toHaveTextContent("Ukuran video maksimal 100 MB.");
    expect(server.posts).toEqual([]);
  });

  it("shows what the server says about a video it cannot use", async () => {
    server.upload = () => errorResponse("Panjang video harus 1 sampai 30 detik.", 422);
    const { log } = await openBumpers();
    await press("Video");
    chooseFile();
    await advance(0);
    expect(screen.getByRole("alert")).toHaveTextContent("Panjang video harus 1 sampai 30 detik.");
    expect(log.bumpers).toBeNull();
  });

  it("does not put it in another place or clip once the user has left", async () => {
    const waiting = later();
    server.upload = () => waiting.reply;
    const { log } = await openBumpers();
    await press("Video");
    chooseFile();
    await press("Outro: Tidak ada");
    await waiting.answer(jsonResponse({ ...VIDEO_ASSET, id: "new" }, 201));
    await advance(0);
    expect(log.bumpers).toBeNull();
  });

  it("still lands when a save tidied the card in the meantime", async () => {
    const waiting = later();
    server.upload = () => waiting.reply;
    const { log, undoTo } = await openBumpers({ bumpers: { intro: { ...CARD, text: "Halo  dunia " }, outro: null } });
    await press("Video");
    chooseFile();
    undoTo({ intro: { ...CARD, text: "Halo dunia" }, outro: null });
    await waiting.answer(jsonResponse({ ...VIDEO_ASSET, id: "new" }, 201));
    await advance(0);
    expect(log.bumpers?.intro).toMatchObject({ kind: "video", asset_id: "new" });
  });

  it("says so when the clip was locked in the meantime", async () => {
    const waiting = later();
    server.upload = () => waiting.reply;
    const { log, change } = await openBumpers();
    await press("Video");
    chooseFile();
    await change({ locked: true });
    await waiting.answer(jsonResponse({ ...VIDEO_ASSET, id: "new" }, 201));
    await advance(0);
    expect(log.bumpers).toBeNull();
    expect(screen.getByRole("alert")).toHaveTextContent("Video sudah diunggah, tetapi klip sedang dikunci. Pilih videonya nanti.");
  });

  it("keeps what was set while it was on its way", async () => {
    const waiting = later();
    server.upload = () => waiting.reply;
    const { log } = await openBumpers({ bumpers: { intro: VIDEO, outro: null } });
    chooseFile();
    fireEvent.change(slider("Volume video"), { target: { value: "60" } });
    fireEvent.blur(slider("Volume video"));
    await waiting.answer(jsonResponse({ ...VIDEO_ASSET, id: "new" }, 201));
    await advance(0);
    expect(log.bumpers?.intro).toMatchObject({ asset_id: "new", volume: 60 });
  });
});

describe("the part that is shown", () => {
  it("cannot be made longer while the length of the video is not known", async () => {
    server.videos = [];
    await openBumpers({ bumpers: { intro: VIDEO, outro: null } });
    expect(slider("Durasi")).toBeDisabled();
  });

  it("is cut, moved and made louder", async () => {
    const preview = { ...PREVIEW, pictures: [{ x: 0.5, focus_y: 0.5, can_move_x: true, can_move_y: false }] };
    const { log } = await openBumpers({ bumpers: { intro: VIDEO, outro: null }, bumperPreview: preview });
    expect(slider("Mulai dari")).toHaveAttribute("max", "4.26");
    slide("Mulai dari", 1.5);
    slide("Volume video", 60);
    slide("Kiri-kanan", 20);
    expect(slider("Atas-bawah")).toBeDisabled();
    expect(log).toMatchObject({ bumpers: { intro: { trim_start: 1.5, volume: 60, x: 0.2 } }, steps: 3 });
  });
});

describe("hiding a video from the list", () => {
  it("can be undone", async () => {
    await openBumpers();
    await press("Video");
    await press("Sembunyikan pembuka");
    expect(queryButton("Pakai pembuka")).toBeNull();
    expect(server.posts).toEqual([]);
    fireEvent.click(within(capsule()).getByRole("button", { name: "Urungkan" }));
    await advance(0);
    expect(button("Pakai pembuka")).toBeInTheDocument();
    await advance(60_000);
    expect(server.posts).toEqual([]);
  });

  it("happens once the chance to undo is over", async () => {
    await openBumpers();
    await press("Video");
    await press("Sembunyikan pembuka");
    await advance(60_000);
    expect(server.posts).toEqual(["DELETE /api/assets/v1"]);
  });

  it("shows it again when that failed", async () => {
    server.hide = () => errorResponse("Berkas tidak ditemukan.", 404);
    await openBumpers();
    await press("Video");
    await press("Sembunyikan pembuka");
    await advance(60_000);
    expect(screen.getByRole("alert")).toHaveTextContent("Berkas tidak ditemukan.");
    expect(button("Pakai pembuka")).toBeInTheDocument();
  });

  it("does not touch the clip that uses it", async () => {
    server.videos = [{ ...VIDEO_ASSET, hidden: true }];
    await openBumpers({ bumpers: { intro: VIDEO, outro: null } });
    expect(queryButton("Pakai pembuka")).toBeNull();
    expect(slider("Mulai dari")).toHaveAttribute("max", "4.26");
  });
});
