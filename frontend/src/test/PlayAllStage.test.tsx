import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BumperSummary } from "../editor/bumper/BumperSummary";
import { PlayAllStage, type PlayAllStageProps } from "../editor/bumper/PlayAllStage";
import { DEFAULT_PLAYER_PREFS } from "../lib/playerPrefs";
import { CARD } from "./bumperHelpers";

let played: string[];
let paused: string[];
let play: () => Promise<void>;
const intro = () => screen.getByLabelText<HTMLVideoElement>("Intro");
const outro = () => screen.getByLabelText<HTMLVideoElement>("Outro");
const props = (changes: Partial<PlayAllStageProps> = {}): PlayAllStageProps => ({
  showing: "intro", introUrl: "/intro.mp4", outroUrl: "/outro.mp4", prefs: DEFAULT_PLAYER_PREFS,
  onEnded: vi.fn(), onFailed: vi.fn(), ...changes,
});

beforeEach(() => {
  played = [];
  paused = [];
  play = async () => {};
  vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(function (this: HTMLMediaElement) {
    played.push(this.getAttribute("src") ?? "");
    return play();
  });
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(function (this: HTMLMediaElement) {
    paused.push(this.getAttribute("src") ?? "");
  });
});

afterEach(() => vi.restoreAllMocks());

describe("PlayAllStage", () => {
  it("covers the clip with the bumper that is on, and has the outro ready before", () => {
    const { container, rerender } = render(<PlayAllStage {...props()} />);
    const cover = container.querySelector(".play-all-stage");
    expect(cover).not.toHaveAttribute("hidden");
    expect(intro()).not.toHaveAttribute("hidden");
    expect(outro()).toHaveAttribute("hidden");
    expect(outro()).toHaveAttribute("preload", "auto");
    expect(played).toEqual(["/intro.mp4"]);
    const ready = outro();
    rerender(<PlayAllStage {...props({ showing: null })} />);
    expect(cover).toHaveAttribute("hidden");
    expect(paused).toEqual(["/intro.mp4"]);
    rerender(<PlayAllStage {...props({ showing: "outro" })} />);
    expect(cover).not.toHaveAttribute("hidden");
    expect(outro()).toBe(ready);
    expect(played).toEqual(["/intro.mp4", "/outro.mp4"]);
  });

  it("follows the volume of the player", () => {
    const { rerender } = render(<PlayAllStage {...props({ prefs: { volume: 0.4, muted: false, rate: 1 } })} />);
    expect([intro().volume, outro().volume]).toEqual([0.4, 0.4]);
    rerender(<PlayAllStage {...props({ prefs: { volume: 0.4, muted: true, rate: 1 } })} />);
    expect([intro().muted, outro().muted]).toEqual([true, true]);
  });

  it("tells when the bumper that is on ends or breaks", () => {
    const given = props();
    render(<PlayAllStage {...given} />);
    fireEvent.ended(intro());
    expect(given.onEnded).toHaveBeenCalledTimes(1);
    fireEvent.error(intro());
    expect(given.onFailed).toHaveBeenCalledWith("Video bumper gagal dimuat.");
  });

  it("tells about a broken outro when its turn comes, not during the clip", () => {
    const given = props({ showing: null });
    const { rerender } = render(<PlayAllStage {...given} />);
    fireEvent.error(outro());
    expect(given.onFailed).not.toHaveBeenCalled();
    rerender(<PlayAllStage {...given} showing="outro" />);
    expect(given.onFailed).toHaveBeenCalledWith("Video bumper gagal dimuat.");
  });

  it("tells when the browser refuses to play", async () => {
    play = () => Promise.reject(new DOMException("no", "NotAllowedError"));
    const given = props();
    await act(async () => void render(<PlayAllStage {...given} />));
    expect(given.onFailed).toHaveBeenCalledWith("Browser menolak memutar bumper. Tekan Putar semua sekali lagi.");
  });

  it("does not call a pause a failure, and is silent once it is gone", async () => {
    play = () => Promise.reject(new DOMException("paused", "AbortError"));
    const given = props();
    const { unmount } = render(<PlayAllStage {...given} />);
    await act(async () => {});
    expect(given.onFailed).not.toHaveBeenCalled();
    unmount();
    expect(paused).toContain("/intro.mp4");
  });
});

describe("the button above the timeline", () => {
  const bumpers = { intro: CARD, outro: null };
  const all = (changes = {}) => ({ phase: "idle" as const, error: null, start: vi.fn(), stop: vi.fn(), ...changes });

  it("is only there with bumpers", () => {
    const { rerender } = render(<BumperSummary clipS={10} bumpers={null} playAll={all()} />);
    expect(screen.queryByRole("button")).toBeNull();
    const idle = all();
    rerender(<BumperSummary clipS={10} bumpers={bumpers} playAll={idle} />);
    fireEvent.click(screen.getByRole("button", { name: "Putar semua" }));
    expect(idle.start).toHaveBeenCalled();
  });

  it("stops while it runs, and tells that it is getting ready", () => {
    const preparing = all({ phase: "preparing" });
    const { rerender } = render(<BumperSummary clipS={10} bumpers={bumpers} playAll={preparing} />);
    expect(screen.getByRole("status")).toHaveTextContent("Menyiapkan bumper...");
    fireEvent.click(screen.getByRole("button", { name: "Berhenti" }));
    expect(preparing.stop).toHaveBeenCalled();
    rerender(<BumperSummary clipS={10} bumpers={bumpers} playAll={all({ phase: "clip" })} />);
    expect(screen.getByRole("status")).toBeEmptyDOMElement();
    expect(screen.getByRole("button", { name: "Berhenti" })).toBeInTheDocument();
  });

  it("tells what went wrong", () => {
    render(<BumperSummary clipS={10} bumpers={bumpers} playAll={all({ error: "Video tidak ditemukan." })} />);
    expect(screen.getByRole("alert")).toHaveTextContent("Video tidak ditemukan.");
  });
});
