import { screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { bumperServer, errorResponse, jsonResponse, NO_PROMPT, openBumpers, videoPrompts } from "./bumperPanel";
import { advance, button, press, queryButton } from "./coverHelpers";
import { capsule } from "./noticeHarness";

const WRITING = "AI sedang menulis. Biasanya sekitar 1 menit, bisa lebih lama saat komputer sibuk.";
const POLL_MS = 1000;
let server: ReturnType<typeof bumperServer>;
const running = { ...NO_PROMPT, state: "running" as const };
const ready = (text: string) => ({ ...NO_PROMPT, updated_at: "2026-12-30T10:00:00Z", text });
const answer = (changes: Parameters<typeof videoPrompts>[0]) => {
  server.prompts = () => jsonResponse(videoPrompts(changes));
};
const openVideo = async () => {
  const panel = await openBumpers();
  await press("Video");
  await advance(0);
  return panel;
};
const prompt = () => screen.queryByRole("textbox", { name: "Prompt video" });

beforeEach(() => {
  vi.useFakeTimers();
  server = bumperServer();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("a prompt for making a video elsewhere", () => {
  it("is written once asked for, and is asked about only while it is being written", async () => {
    await openVideo();
    expect(server.posts).toEqual([]);
    expect(prompt()).toBeNull();
    answer({ intro: running });
    await press("Buat prompt video");
    expect(server.posts).toEqual(["POST /api/clips/c1/bumpers/intro/video-prompt"]);
    expect(screen.getByText(WRITING)).toHaveAttribute("role", "status");
    expect(button("Buat prompt video")).toBeDisabled();
    const before = server.promptReads;
    await advance(POLL_MS);
    expect(server.promptReads).toBe(before + 1);
    answer({ intro: ready("A slow push-in on a desk.") });
    await advance(POLL_MS);
    expect(prompt()).toHaveValue("A slow push-in on a desk.");
    expect(prompt()).toHaveAttribute("readonly");
    expect(screen.getByText("Tempel di layanan video pilihan Anda, lalu unggah hasilnya di sini.")).toBeInTheDocument();
    expect(screen.queryByText(WRITING)).toBeNull();
    const after = server.promptReads;
    await advance(5 * POLL_MS);
    expect(server.promptReads).toBe(after);
  });

  it("is copied with a button", async () => {
    const writeText = vi.fn(async () => {});
    vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
    answer({ intro: ready("A desk.") });
    await openVideo();
    await press("Salin");
    expect(writeText).toHaveBeenCalledWith("A desk.");
    expect(capsule()).toHaveTextContent("Prompt disalin.");
  });

  it("that failed says why, and can be asked for again", async () => {
    await openVideo();
    answer({ intro: { ...NO_PROMPT, state: "failed", message: "Ollama tidak berjalan." } });
    await press("Buat prompt video");
    await advance(POLL_MS);
    expect(screen.getByRole("alert")).toHaveTextContent("Ollama tidak berjalan.");
    await press("Buat prompt video");
    expect(server.posts).toHaveLength(2);
  });

  it("says what the server says when it cannot start", async () => {
    server.startPrompt = () => errorResponse("Klip sedang dikunci.");
    await openVideo();
    await press("Buat prompt video");
    expect(screen.getByRole("alert")).toHaveTextContent("Klip sedang dikunci.");
    expect(button("Buat prompt video")).toBeEnabled();
  });

  it("says so when it vanished, as after a restart of the server", async () => {
    await openVideo();
    answer({});
    await press("Buat prompt video");
    await advance(POLL_MS);
    expect(screen.getByRole("alert")).toHaveTextContent("Penulisan terhenti. Coba lagi.");
  });

  it("says so when the server cannot tell", async () => {
    server.prompts = () => errorResponse("Gagal membaca.", 500);
    await openVideo();
    expect(screen.getByRole("alert")).toHaveTextContent("Gagal membaca.");
  });

  it("is another one for the outro", async () => {
    answer({ intro: ready("Intro."), outro: running });
    await openVideo();
    expect(prompt()).toHaveValue("Intro.");
    expect(button("Buat prompt video")).toBeEnabled();
    await press("Outro: Tidak ada");
    await press("Video");
    await advance(0);
    expect(prompt()).toBeNull();
    expect(button("Buat prompt video")).toBeDisabled();
  });

  it("is not asked for in the other kinds", async () => {
    await openBumpers();
    await press("Kartu");
    expect(queryButton("Buat prompt video")).toBeNull();
    expect(server.promptReads).toBe(0);
  });
});
