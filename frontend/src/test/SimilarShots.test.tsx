import { act, fireEvent, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { POLL_MS } from "../api/cover";
import {
  LEFT, RIGHT, SEARCHING, SHOTS, WHOLE, faceButton, failing, found, mockSplitServer, renderPicker, shot,
} from "./splitPickerHelpers";

const starts = (asked: string[]) => asked.filter((line) => line.startsWith("POST") && line.includes("/split/shots")).length;
const boxes = () => screen.queryAllByRole<HTMLInputElement>("checkbox").map((box) => box.checked);

async function pickTwo() {
  fireEvent.click(await faceButton(1));
  fireEvent.click(await faceButton(2));
}

describe("similar camera pictures in the split window", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("uses the split on the picture on screen and the ticked ones", async () => {
    const { asked } = mockSplitServer();
    const { onApply } = renderPicker();
    await pickTwo();
    expect(await screen.findByText("Pakai juga di gambar serupa (1)")).toBeInTheDocument();
    expect(starts(asked)).toBe(0);
    fireEvent.click(screen.getByRole("button", { name: "Pakai di 2 gambar" }));
    expect(onApply.mock.calls[0][1]).toEqual([{ start: 0, end: 4 }, { start: 6, end: 20 }]);
  });

  it("ticks and clears, and shows the other pictures only when asked", async () => {
    mockSplitServer();
    renderPicker();
    await pickTwo();
    expect(boxes()).toEqual([true]);
    fireEvent.click(screen.getByRole("button", { name: "Kosongkan" }));
    expect(screen.getByRole("button", { name: "Pakai di 1 gambar" })).toBeEnabled();
    fireEvent.click(screen.getByRole("button", { name: "Tampilkan gambar lain" }));
    expect(boxes()).toEqual([false, false]);
    fireEvent.click(screen.getByRole("checkbox", { name: /00:04/ }));
    fireEvent.click(screen.getByRole("button", { name: "Pilih semua" }));
    expect(screen.getByRole("button", { name: "Pakai di 3 gambar" })).toBeInTheDocument();
  });

  it("says so when no picture is alike", async () => {
    mockSplitServer({ shots: found([shot(0, 0, 4), shot(1, 4, 20)]) });
    renderPicker();
    expect(await screen.findByText("Tidak ada gambar serupa di klip ini.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Pilih semua" })).toBeNull();
  });

  it("says why the picture on screen cannot be split when it shows too briefly in the part", async () => {
    mockSplitServer({ shots: found([shot(0, 0, 2.1), shot(1, 2.1, 20)]) });
    const part = { ...WHOLE, start: 2 };
    renderPicker({ segment: part, segments: [{ ...WHOLE, end: 2 }, part], at: 2.05 });
    await pickTwo();
    expect(await screen.findByText(/terlalu singkat/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Pakai di 1 gambar" })).toBeDisabled();
  });

  it("starts the search, and waits with the button until it is done", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { server, asked } = mockSplitServer({ shots: { state: "idle", message: null, shots: null } });
    renderPicker();
    await pickTwo();
    expect(screen.getByText("Mencari pergantian kamera...")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Pakai" })).toBeDisabled();
    expect(starts(asked)).toBe(1);
    server.shots = found();
    await act(() => vi.advanceTimersByTimeAsync(POLL_MS));
    expect(await screen.findByRole("button", { name: "Pakai di 2 gambar" })).toBeEnabled();
    expect(starts(asked)).toBe(1);
  });

  it("does not start a second search while one runs", async () => {
    const { asked } = mockSplitServer({ shots: SEARCHING });
    renderPicker();
    expect(await screen.findByText("Mencari pergantian kamera...")).toBeInTheDocument();
    await faceButton(1);
    expect(starts(asked)).toBe(0);
  });

  it("tries an earlier failure anew, and after another one leaves the choice to the user", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const failed = { state: "failed", message: "Pergantian kamera gagal dicari. Coba lagi.", shots: null };
    const { server, asked } = mockSplitServer({ shots: failed });
    const { onApply } = renderPicker();
    await pickTwo();
    await vi.waitFor(() => expect(starts(asked)).toBe(1));
    await act(() => vi.advanceTimersByTimeAsync(POLL_MS));
    expect(await screen.findByText(failed.message)).toBeInTheDocument();
    expect(starts(asked)).toBe(1);
    fireEvent.click(screen.getByRole("button", { name: "Pakai di bagian ini saja" }));
    expect(onApply.mock.calls[0][1]).toEqual([{ start: 0, end: 20 }]);
    server.start = found();
    fireEvent.click(screen.getByRole("button", { name: "Coba lagi" }));
    expect(await screen.findByRole("button", { name: "Pakai di 2 gambar" })).toBeInTheDocument();
  });

  it("shows why the search could not start", async () => {
    mockSplitServer({ shots: { state: "idle", message: null, shots: null }, start: failing("Server sibuk.") });
    renderPicker();
    expect(await screen.findByText("Server sibuk.")).toBeInTheDocument();
  });

  it("searches again when the pictures are gone, and keeps the ticks the user changed", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { server, asked } = mockSplitServer({ shots: { ...SEARCHING, shots: SHOTS } });
    renderPicker();
    await pickTwo();
    fireEvent.click(await screen.findByRole("checkbox", { name: /00:06/ }));
    server.shots = { state: "idle", message: null, shots: null };
    await act(() => vi.advanceTimersByTimeAsync(POLL_MS));
    await vi.waitFor(() => expect(starts(asked)).toBe(1));
    server.shots = found([shot(0, 0, 4, [2, 3]), shot(1, 4, 6), shot(2, 6, 12, [0]), shot(3, 12, 20, [0])]);
    await act(() => vi.advanceTimersByTimeAsync(POLL_MS));
    await screen.findByText("Pakai juga di gambar serupa (2)");
    expect(boxes()).toEqual([false, true]);
  });

  it("keeps the pictures ticked that were split together before", async () => {
    const people = [{ x: 0.25, y: 0.5, zoom: 2 }, { x: 0.75, y: 0.5, zoom: 2 }];
    const split = (start: number, end: number) =>
      ({ ...WHOLE, start, end, layout: "people_split" as const, params: { people } });
    mockSplitServer({ people: { faces: [LEFT, RIGHT] } });
    const segments = [split(0, 4), { ...WHOLE, start: 4, end: 6 }, split(6, 20)];
    renderPicker({ segment: segments[0], segments });
    await screen.findByText("Pakai juga di gambar serupa (1)");
    fireEvent.change(screen.getByRole("slider", { name: "Perbesar orang 1" }), { target: { value: "3" } });
    expect(boxes()).toEqual([true]);
  });
});
