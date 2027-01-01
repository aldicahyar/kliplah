import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { canvasFor } from "../editor/canvas";
import { personAt, splitParts } from "../lib/peopleSplit";
import { LEFT, RIGHT, WHOLE, clickAt, faceButton, failing, findPicture, json, mockSplitServer, renderPicker } from "./splitPickerHelpers";

const HD = { width: 1920, height: 1080 };
const PARTS = splitParts(2, canvasFor("9:16"));
const PICKED_LEFT = personAt({ x: 0.2, y: 0.4 }, LEFT, 2, PARTS[0], HD);
const PICKED_RIGHT = personAt({ x: 0.8, y: 0.4 }, RIGHT, 2, PARTS[1], HD);

const numbers = () => screen.queryAllByRole("button", { name: /^Orang \d$/ });
const zoomOf = (n: number) => screen.getByRole<HTMLInputElement>("slider", { name: `Perbesar orang ${n}` });
const applyButton = () => screen.findByRole("button", { name: /^Pakai di \d gambar$/ });
const pointer = (type: string, x: number, y: number) =>
  new MouseEvent(type, { bubbles: true, clientX: x * 960, clientY: y * 540, button: 0 });

function drag(picture: HTMLElement, from: [number, number], to: [number, number]) {
  fireEvent(picture, pointer("pointerdown", ...from));
  fireEvent(window, pointer("pointermove", ...to));
  fireEvent(window, pointer("pointerup", ...to));
  clickAt(picture, ...to);
}

describe("editor/split/SplitPicker", () => {
  afterEach(() => vi.restoreAllMocks());

  it("asks for the picture at the chosen moment and for the people on it", async () => {
    const { asked } = mockSplitServer();
    renderPicker({ at: 7.5 });
    await faceButton(2);
    expect(asked).toContain('POST /api/clips/clip-1/cover/frame {"at":7.5}');
    expect(asked).toContain('POST /api/clips/clip-1/split/people {"key":"0123456789abcdef"}');
    expect(screen.getByRole("dialog", { name: "Bagi layar" })).toBeInTheDocument();
    expect(screen.getByText("Klik 2 atau 3 orang. Urutan klik = atas ke bawah.")).toBeInTheDocument();
  });

  it("says left to right for a wide clip", () => {
    mockSplitServer();
    renderPicker({ outputCanvas: canvasFor("16:9") });
    expect(screen.getByText("Klik 2 atau 3 orang. Urutan klik = kiri ke kanan.")).toBeInTheDocument();
  });

  it("applies the people in the order of the clicks", async () => {
    mockSplitServer();
    const { onApply } = renderPicker();
    fireEvent.click(await faceButton(2));
    expect(screen.getByText("Pilih minimal 2 orang.")).toBeInTheDocument();
    expect(await applyButton()).toBeDisabled();
    clickAt(await findPicture(), 0.21, 0.5);
    expect(screen.queryByText("Pilih minimal 2 orang.")).toBeNull();
    fireEvent.click(await applyButton());
    expect(onApply).toHaveBeenCalledTimes(1);
    expect(onApply.mock.calls[0][0]).toEqual([
      personAt({ x: 0.8, y: 0.4 }, RIGHT, 2, PARTS[0], HD), personAt({ x: 0.2, y: 0.4 }, LEFT, 2, PARTS[1], HD),
    ]);
  });

  it("works before the faces are found, and faces that come late change nothing", async () => {
    let answer: (response: Response) => void = () => {};
    mockSplitServer({ people: () => new Promise<Response>((resolve) => { answer = resolve; }) });
    renderPicker();
    const picture = await findPicture();
    expect(screen.getByText("Mencari orang...")).toBeInTheDocument();
    clickAt(picture, 0.25, 0.4);
    clickAt(picture, 0.8, 0.4);
    const before = [zoomOf(1).value, zoomOf(2).value];
    expect(before).toEqual(["1.5", "1.5"]);
    await act(async () => answer(json({ faces: [LEFT, RIGHT] })));
    expect(await faceButton(1)).toHaveAttribute("aria-pressed", "true");
    expect([zoomOf(1).value, zoomOf(2).value]).toEqual(before);
    fireEvent.click(await faceButton(1));
    expect(numbers()).toHaveLength(2);
  });

  it.each([
    ["nobody is found", { faces: [] }],
    ["the search fails", failing("Gagal")],
  ])("leaves picking to the user when %s", async (_name, people) => {
    mockSplitServer({ people });
    renderPicker();
    const picture = await findPicture();
    expect(await screen.findByText("Orang tidak terdeteksi. Klik langsung di gambar.")).toBeInTheDocument();
    clickAt(picture, 0.3, 0.4);
    expect(numbers()).toHaveLength(1);
  });

  it("selects a box clicked in its middle, and adds someone at its edge", async () => {
    mockSplitServer({ people: { faces: [LEFT] } });
    renderPicker();
    const picture = await findPicture();
    fireEvent.click(await faceButton(1));
    clickAt(picture, 0.8, 0.4);
    expect(numbers()[1]).toHaveAttribute("aria-pressed", "true");
    // Inside the first box, 638 px wide around 0.2, but outside its middle half and away from the face.
    clickAt(picture, 0.2, 0.55);
    expect(numbers()[0]).toHaveAttribute("aria-pressed", "true");
    expect(numbers()).toHaveLength(2);
    clickAt(picture, 0.34, 0.4);
    expect(numbers()).toHaveLength(3);
  });

  it("adds someone who was not found right beside a picked face", async () => {
    mockSplitServer({ people: { faces: [{ x0: 0.45, y0: 0.2, x1: 0.6, y1: 0.5 }] } });
    renderPicker();
    fireEvent.click(await faceButton(1));
    clickAt(await findPicture(), 0.34, 0.3);
    expect(numbers()).toHaveLength(2);
  });

  it("selects by the number, and refuses a fourth person", async () => {
    mockSplitServer({ people: { faces: [] } });
    renderPicker();
    const picture = await findPicture();
    for (const x of [0.1, 0.5, 0.9]) clickAt(picture, x, 0.5);
    fireEvent.click(numbers()[0]);
    expect(numbers()[0]).toHaveAttribute("aria-pressed", "true");
    clickAt(picture, 0.3, 0.02);
    expect(numbers()).toHaveLength(3);
    expect(screen.getByText("Paling banyak 3 orang. Hapus satu dulu.")).toBeInTheDocument();
  });

  it("drags a box without the click at the end doing anything", async () => {
    mockSplitServer({ people: { faces: [] } });
    const { onApply } = renderPicker();
    const picture = await findPicture();
    clickAt(picture, 0.4, 0.5);
    clickAt(picture, 0.9, 0.5);
    drag(picture, [0.4, 0.5], [0.5, 0.5]);
    drag(picture, [0.9, 0.5], [0.8, 0.5]);
    expect(numbers()).toHaveLength(2);
    fireEvent.click(await applyButton());
    const [people] = onApply.mock.calls[0];
    expect(people[0]).toMatchObject({ x: 0.5, zoom: 1.5 });
    // The box at the edge is shown around 0.789 and follows the pointer from there, without lagging.
    expect(people[1].x).toBeCloseTo(0.689, 3);
  });

  it("enlarges with the slider and with Ctrl+wheel over a box", async () => {
    mockSplitServer({ people: { faces: [] } });
    renderPicker();
    const picture = await findPicture();
    clickAt(picture, 0.3, 0.5);
    clickAt(picture, 0.7, 0.5);
    fireEvent.change(zoomOf(1), { target: { value: "2.4" } });
    expect(zoomOf(1).value).toBe("2.4");
    const wheel = new WheelEvent("wheel", { deltaY: -100, ctrlKey: true, bubbles: true, cancelable: true, clientX: 672, clientY: 270 });
    fireEvent(picture, wheel);
    expect(wheel.defaultPrevented).toBe(true);
    expect(zoomOf(2).value).toBe("1.55");
  });

  it("works with the keyboard alone", async () => {
    mockSplitServer({ people: { faces: [] } });
    const { onApply } = renderPicker();
    const picture = await findPicture();
    const addInMiddle = screen.getByRole("button", { name: "Tambah orang di tengah" });
    fireEvent.click(addInMiddle);
    fireEvent.click(addInMiddle);
    fireEvent.keyDown(numbers()[1], { key: "ArrowRight" });
    fireEvent.keyDown(numbers()[1], { key: "ArrowLeft", shiftKey: true });
    fireEvent.click(await applyButton());
    expect(onApply.mock.calls[0][0].map((p: { x: number }) => p.x)).toEqual([0.5, 0.46]);
    fireEvent.keyDown(numbers()[1], { key: "Delete" });
    expect(numbers()).toHaveLength(1);
    expect(picture).toHaveFocus();
  });

  it("moves people up and down, and removes them", async () => {
    mockSplitServer();
    const { onApply } = renderPicker();
    fireEvent.click(await faceButton(1));
    fireEvent.click(await faceButton(2));
    expect(screen.getByRole("button", { name: "Naik, orang 1" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Turun, orang 2" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Turun, orang 1" }));
    fireEvent.click(await applyButton());
    expect(onApply.mock.calls[0][0]).toEqual([PICKED_RIGHT, PICKED_LEFT]);
    fireEvent.click(screen.getByRole("button", { name: "Hapus, orang 1" }));
    expect(numbers()).toHaveLength(1);
  });

  it("opens with the people the part has", async () => {
    mockSplitServer();
    const people = [PICKED_LEFT, { ...PICKED_RIGHT, zoom: 1.35 }];
    const segment = { ...WHOLE, layout: "people_split" as const, params: { people } };
    const { onApply } = renderPicker({ segment, segments: [segment] });
    await findPicture();
    expect(zoomOf(2).value).toBe("1.35");
    fireEvent.click(await applyButton());
    expect(onApply.mock.calls[0][0]).toEqual(people);
  });

  it("offers to try again when the picture cannot be made or shown", async () => {
    const { server } = mockSplitServer();
    const frame = server.frame;
    server.frame = failing("Gagal");
    const { container } = renderPicker();
    expect(await screen.findByText("Gambar tidak bisa disiapkan.")).toBeInTheDocument();
    server.frame = frame;
    fireEvent.click(screen.getByRole("button", { name: "Coba lagi" }));
    await findPicture();
    const image = container.querySelector("img");
    if (!image) throw new Error("no picture");
    fireEvent.error(image);
    expect(screen.getByText("Gambar tidak bisa disiapkan.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Coba lagi" }));
    await findPicture();
  });

  it("changes nothing when cancelled, closed or left with Escape", async () => {
    mockSplitServer();
    const { onApply, onClose } = renderPicker();
    await findPicture();
    fireEvent.click(screen.getByRole("button", { name: "Batal" }));
    fireEvent.click(screen.getByRole("button", { name: "Tutup" }));
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(3);
    expect(onApply).not.toHaveBeenCalled();
  });

  it("ignores answers meant for a window that was closed", async () => {
    let answer: (response: Response) => void = () => {};
    const { server } = mockSplitServer();
    const frame = server.frame;
    server.frame = () => new Promise<Response>((resolve) => { answer = resolve; });
    renderPicker({ at: 2 }).unmount();
    server.frame = () => new Promise<Response>(() => {});
    renderPicker({ at: 12 });
    await act(async () => answer(json(frame)));
    expect(screen.queryByRole("group", { name: "Gambar untuk memilih orang" })).toBeNull();
    expect(screen.getByText("Menyiapkan gambar...")).toBeInTheDocument();
  });

  it("keeps the editor's shortcuts out and gives the focus back", async () => {
    mockSplitServer();
    const opener = document.createElement("button");
    document.body.append(opener);
    opener.focus();
    const onWindowKey = vi.fn();
    window.addEventListener("keydown", onWindowKey);
    const { unmount } = renderPicker();
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByRole("button", { name: "Tutup" })).toHaveFocus();
    fireEvent.keyDown(dialog, { key: "Delete" });
    expect(onWindowKey).not.toHaveBeenCalled();
    unmount();
    await waitFor(() => expect(opener).toHaveFocus());
    window.removeEventListener("keydown", onWindowKey);
    opener.remove();
  });
});
