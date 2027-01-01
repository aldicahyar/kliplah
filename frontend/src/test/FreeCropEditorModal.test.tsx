import { act, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { CropRect } from "../editor/cover/freeCrop";
import { CoverCropPreview } from "../editor/library/cover/CoverCropPreview";
import {
  FreeCropEditorModal,
  type FreeCropEditorModalProps,
} from "../editor/library/cover/FreeCropEditorModal";

const DEFAULT_CROP: CropRect = { x0: 0.2, y0: 0.1, x1: 0.7, y1: 0.8 };
const FULL_CROP: CropRect = { x0: 0, y0: 0, x1: 1, y1: 1 };
const HANDLE_LABELS = [
  "Tarik sisi atas",
  "Tarik sisi bawah",
  "Tarik sisi kanan",
  "Tarik sisi kiri",
  "Tarik sudut kiri atas",
  "Tarik sudut kanan atas",
  "Tarik sudut kiri bawah",
  "Tarik sudut kanan bawah",
] as const;

function renderModal(overrides: Partial<FreeCropEditorModalProps> = {}) {
  const onSave = vi.fn<(crop: CropRect) => void>();
  const onCancel = vi.fn<() => void>();
  const onCropChange = vi.fn<(crop: CropRect) => void>();
  const onCommitPreview = vi.fn<(crop: CropRect) => void>();
  const props: FreeCropEditorModalProps = {
    open: true,
    title: "Atur Crop Gambar 4",
    sourceUrl: "/api/media/frame-1.jpg",
    sourceSize: { width: 1920, height: 1080 },
    slotAspect: 1,
    initialCrop: DEFAULT_CROP,
    saving: false,
    error: null,
    resultLabel: "Hasil Gambar 4",
    fullCardPreview: <div data-testid="card-preview">Kartu contoh</div>,
    onCropChange,
    onCommitPreview,
    onSave,
    onCancel,
    ...overrides,
  };
  const view = render(<FreeCropEditorModal {...props} />);
  return {
    ...view,
    props,
    onSave,
    onCancel,
    onCropChange,
    onCommitPreview,
  };
}

function firePointer(
  el: Element,
  type: "pointerdown" | "pointermove" | "pointerup" | "pointercancel" | "lostpointercapture",
  init: { pointerId: number; button?: number; clientX?: number; clientY?: number },
) {
  const ev = new MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    button: init.button ?? 0,
    clientX: init.clientX ?? 0,
    clientY: init.clientY ?? 0,
  });
  Object.defineProperty(ev, "pointerId", { value: init.pointerId });
  act(() => {
    el.dispatchEvent(ev);
  });
}

function mockStageBounds(dialog: HTMLElement, rect = { width: 500, height: 280 }) {
  const stage = dialog.querySelector(".cover-crop-canvas");
  if (!stage) throw new Error("Expected .cover-crop-canvas element");
  vi.spyOn(stage, "getBoundingClientRect").mockReturnValue({
    x: 0,
    y: 0,
    top: 0,
    left: 0,
    right: rect.width,
    bottom: rect.height,
    width: rect.width,
    height: rect.height,
    toJSON: () => ({}),
  });
  return stage;
}

describe("CoverCropPreview", () => {
  it("renders exact slot aspect ratio, darkened blurred backdrop, and pixel readout", () => {
    const { container } = render(
      <CoverCropPreview
        sourceUrl="/api/media/sample.jpg"
        sourceSize={{ width: 1000, height: 500 }}
        crop={{ x0: 0.2, y0: 0, x1: 0.7, y1: 1 }}
        slotAspect={16 / 9}
        label="Hasil Gambar 4"
      />,
    );
    const slot = container.querySelector(".cover-crop-preview-slot");
    const backdrop = container.querySelector(".cover-crop-preview-bg");
    const foreground = container.querySelector(".cover-crop-preview-fg");

    expect(slot).toBeInTheDocument();
    expect(slot?.getAttribute("style")).toContain(`aspect-ratio: ${16 / 9}`);
    expect(backdrop?.getAttribute("style")).toContain("brightness(0.45)");
    expect(backdrop?.getAttribute("style")).toContain("blur(");
    expect(foreground).toBeInTheDocument();
    expect(screen.getByText("500×500 px")).toBeInTheDocument();
  });
});

describe("FreeCropEditorModal", () => {
  it("renders accessible modal with 8 handles, drag box, stacked previews, and footer controls", () => {
    renderModal();
    const dialog = screen.getByRole("dialog", { name: "Atur Crop Gambar 4" });
    expect(dialog).toHaveAttribute("aria-modal", "true");

    for (const label of HANDLE_LABELS) {
      expect(screen.getByRole("button", { name: label })).toBeInTheDocument();
    }
    expect(screen.getByRole("button", { name: "Geser area potong" })).toBeInTheDocument();

    const fullPreviewHeading = screen.getByText("Pratinjau Kartu Penuh");
    const resultHeading = screen.getByText("Hasil Gambar 4");
    expect(screen.getByText("Utuh + Blur")).toBeInTheDocument();
    expect(screen.getByTestId("card-preview")).toBeInTheDocument();

    // Full card preview must appear strictly before the single-slot result preview.
    expect(fullPreviewHeading.compareDocumentPosition(resultHeading) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    expect(screen.getByRole("button", { name: "Reset kotak" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Batal" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Simpan" })).toBeInTheDocument();
  });

  it("calls onCancel on Escape, cancel event, and Batal; calls onSave with current crop", () => {
    const { onCancel, onSave } = renderModal();
    const dialog = screen.getByRole("dialog", { name: "Atur Crop Gambar 4" });

    fireEvent.keyDown(dialog, { key: "Escape" });
    expect(onCancel).toHaveBeenCalledTimes(1);

    fireEvent(dialog, new Event("cancel", { cancelable: true }));
    expect(onCancel).toHaveBeenCalledTimes(2);

    fireEvent.click(screen.getByRole("button", { name: "Batal" }));
    expect(onCancel).toHaveBeenCalledTimes(3);

    fireEvent.click(screen.getByRole("button", { name: "Simpan" }));
    expect(onSave).toHaveBeenCalledExactlyOnceWith(DEFAULT_CROP);
  });

  it("shows error visibly without closing and disables Simpan with loading text while saving", () => {
    const { rerender, props } = renderModal({ saving: false, error: "Gagal menyimpan" });
    expect(screen.getByRole("dialog", { name: "Atur Crop Gambar 4" })).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent("Gagal menyimpan");

    rerender(<FreeCropEditorModal {...props} saving error={null} />);
    const saveButton = screen.getByRole("button", { name: "Menyimpan..." });
    expect(saveButton).toBeDisabled();
    expect(screen.getByRole("button", { name: "Reset kotak" })).toBeDisabled();
  });

  it("renders Ambil ulang detik pemutar only when onRefetch is provided", () => {
    const { rerender, props } = renderModal({ onRefetch: undefined });
    expect(screen.queryByRole("button", { name: "Ambil ulang detik pemutar" })).toBeNull();

    const onRefetch = vi.fn();
    rerender(<FreeCropEditorModal {...props} onRefetch={onRefetch} refetchPending={false} />);
    const refetchButton = screen.getByRole("button", { name: "Ambil ulang detik pemutar" });
    fireEvent.click(refetchButton);
    expect(onRefetch).toHaveBeenCalledTimes(1);

    rerender(<FreeCropEditorModal {...props} onRefetch={onRefetch} refetchPending />);
    expect(screen.getByRole("button", { name: "Ambil ulang detik pemutar" })).toBeDisabled();
  });

  it("uses pointer capture on resize/move, avoids stale drag deltas, and fires onCommitPreview on pointerup", () => {
    const { onCropChange, onCommitPreview, onSave } = renderModal();
    const dialog = screen.getByRole("dialog", { name: "Atur Crop Gambar 4" });
    mockStageBounds(dialog, { width: 500, height: 400 });

    const eastHandle = screen.getByRole("button", { name: "Tarik sisi kanan" });
    const setCapture = vi.fn();
    const releaseCapture = vi.fn();
    Object.defineProperty(eastHandle, "setPointerCapture", { value: setCapture });
    Object.defineProperty(eastHandle, "releasePointerCapture", { value: releaseCapture });

    firePointer(eastHandle, "pointerdown", { pointerId: 7, button: 0, clientX: 350, clientY: 160 });
    expect(setCapture).toHaveBeenCalledWith(7);

    // Move +50px (+0.10), then move to +100px (+0.20) from pointer-down origin.
    firePointer(eastHandle, "pointermove", { pointerId: 7, clientX: 400, clientY: 160 });
    firePointer(eastHandle, "pointermove", { pointerId: 7, clientX: 450, clientY: 160 });
    expect(onCommitPreview).not.toHaveBeenCalled();

    const expectedAfterResize: CropRect = { x0: 0.2, y0: 0.1, x1: 0.9, y1: 0.8 };
    const lastLive = onCropChange.mock.calls.at(-1)?.[0];
    expect(lastLive?.x0).toBeCloseTo(expectedAfterResize.x0, 6);
    expect(lastLive?.y0).toBeCloseTo(expectedAfterResize.y0, 6);
    expect(lastLive?.x1).toBeCloseTo(expectedAfterResize.x1, 6);
    expect(lastLive?.y1).toBeCloseTo(expectedAfterResize.y1, 6);

    firePointer(eastHandle, "pointerup", { pointerId: 7, clientX: 0, clientY: 0 });
    expect(releaseCapture).toHaveBeenCalledWith(7);
    expect(onCommitPreview).toHaveBeenCalledTimes(1);
    const committed = onCommitPreview.mock.calls[0]?.[0];
    expect(committed?.x1).toBeCloseTo(0.9, 6);

    fireEvent.click(screen.getByRole("button", { name: "Simpan" }));
    const saved = onSave.mock.calls[0]?.[0];
    expect(saved?.x1).toBeCloseTo(0.9, 6);

    // Dragging the center box translates the crop without changing its size.
    const dragBox = screen.getByRole("button", { name: "Geser area potong" });
    firePointer(dragBox, "pointerdown", { pointerId: 8, button: 0, clientX: 250, clientY: 160 });
    firePointer(dragBox, "pointermove", { pointerId: 8, clientX: 300, clientY: 200 });
    firePointer(dragBox, "pointerup", { pointerId: 8, clientX: 0, clientY: 0 });
    expect(onCommitPreview).toHaveBeenCalledTimes(2);
    const moved = onCommitPreview.mock.calls[1]?.[0];
    expect(moved?.x0).toBeCloseTo(0.3, 6);
    expect(moved?.x1).toBeCloseTo(1.0, 6);
    expect(moved?.y0).toBeCloseTo(0.2, 6);
    expect(moved?.y1).toBeCloseTo(0.9, 6);

    // Pointer cancel releases drag state without committing preview.
    firePointer(dragBox, "pointerdown", { pointerId: 9, button: 0, clientX: 250, clientY: 160 });
    firePointer(dragBox, "pointercancel", { pointerId: 9 });
    expect(onCommitPreview).toHaveBeenCalledTimes(2);
  });

  it("resets crop to full frame on Reset kotak and notifies live and commit callbacks", () => {
    const { onCropChange, onCommitPreview, onSave } = renderModal();
    fireEvent.click(screen.getByRole("button", { name: "Reset kotak" }));

    expect(onCropChange).toHaveBeenCalledWith(FULL_CROP);
    expect(onCommitPreview).toHaveBeenCalledWith(FULL_CROP);

    fireEvent.click(screen.getByRole("button", { name: "Simpan" }));
    expect(onSave).toHaveBeenCalledExactlyOnceWith(FULL_CROP);
  });

  it("supports keyboard nudging on drag box and handles", () => {
    const { onCropChange, onCommitPreview } = renderModal();
    const dragBox = screen.getByRole("button", { name: "Geser area potong" });
    fireEvent.keyDown(dragBox, { key: "ArrowRight", shiftKey: true });

    const moved = onCropChange.mock.calls.at(-1)?.[0];
    expect(moved?.x0).toBeCloseTo(0.25, 6);
    expect(moved?.x1).toBeCloseTo(0.75, 6);
    expect(onCommitPreview).toHaveBeenCalledTimes(1);

    const northHandle = screen.getByRole("button", { name: "Tarik sisi atas" });
    fireEvent.keyDown(northHandle, { key: "ArrowDown" });
    const resized = onCropChange.mock.calls.at(-1)?.[0];
    expect(resized?.y0).toBeCloseTo(0.11, 6);
    expect(resized?.y1).toBeCloseTo(0.8, 6);
    expect(onCommitPreview).toHaveBeenCalledTimes(2);
  });

  it("resets crop on reopen or sourceUrl change, not on fresh initialCrop identity while open", () => {
    const { rerender, props, onSave } = renderModal();
    fireEvent.click(screen.getByRole("button", { name: "Reset kotak" }));

    // Fresh object reference while open must keep user's current crop.
    rerender(<FreeCropEditorModal {...props} initialCrop={{ ...DEFAULT_CROP }} />);
    fireEvent.click(screen.getByRole("button", { name: "Simpan" }));
    expect(onSave).toHaveBeenLastCalledWith(FULL_CROP);

    // Changing sourceUrl (e.g. refetch) resets to initialCrop.
    rerender(
      <FreeCropEditorModal
        {...props}
        sourceUrl="/api/media/frame-2.jpg"
        initialCrop={DEFAULT_CROP}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Simpan" }));
    expect(onSave).toHaveBeenLastCalledWith(DEFAULT_CROP);

    // Closing and reopening resets to the latest initialCrop.
    fireEvent.click(screen.getByRole("button", { name: "Reset kotak" }));
    rerender(<FreeCropEditorModal {...props} open={false} initialCrop={DEFAULT_CROP} />);
    expect(screen.queryByRole("dialog")).toBeNull();
    rerender(<FreeCropEditorModal {...props} open initialCrop={DEFAULT_CROP} />);
    fireEvent.click(screen.getByRole("button", { name: "Simpan" }));
    expect(onSave).toHaveBeenLastCalledWith(DEFAULT_CROP);
  });

  it("does not dismiss when a press starts inside the modal and ends on the backdrop", () => {
    const { onCancel } = renderModal();
    const dialog = screen.getByRole("dialog", { name: "Atur Crop Gambar 4" });
    const dragBox = screen.getByRole("button", { name: "Geser area potong" });

    fireEvent.mouseDown(dragBox);
    fireEvent.click(dialog);
    expect(onCancel).not.toHaveBeenCalled();

    fireEvent.mouseDown(dialog);
    fireEvent.click(dialog);
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it("restores backdrop dismissal after closing mid-drag and reopening", () => {
    const { rerender, props, onCancel } = renderModal();
    let dialog = screen.getByRole("dialog", { name: "Atur Crop Gambar 4" });
    mockStageBounds(dialog, { width: 500, height: 400 });

    const eastHandle = screen.getByRole("button", { name: "Tarik sisi kanan" });
    firePointer(eastHandle, "pointerdown", { pointerId: 11, button: 0, clientX: 350, clientY: 160 });

    rerender(<FreeCropEditorModal {...props} open={false} />);
    rerender(<FreeCropEditorModal {...props} open />);

    dialog = screen.getByRole("dialog", { name: "Atur Crop Gambar 4" });
    fireEvent.mouseDown(dialog);
    fireEvent.click(dialog);
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it("clears drag state on lostpointercapture without firing onCommitPreview", () => {
    const { onCommitPreview, onCancel } = renderModal();
    const dialog = screen.getByRole("dialog", { name: "Atur Crop Gambar 4" });
    mockStageBounds(dialog, { width: 500, height: 400 });

    const eastHandle = screen.getByRole("button", { name: "Tarik sisi kanan" });
    firePointer(eastHandle, "pointerdown", { pointerId: 12, button: 0, clientX: 350, clientY: 160 });
    firePointer(eastHandle, "lostpointercapture", { pointerId: 12 });

    expect(onCommitPreview).not.toHaveBeenCalled();
    fireEvent.mouseDown(dialog);
    fireEvent.click(dialog);
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it("disables Batal and ignores Escape, cancel, and backdrop dismissal while saving", () => {
    const { onCancel } = renderModal({ saving: true });
    const dialog = screen.getByRole("dialog", { name: "Atur Crop Gambar 4" });

    expect(screen.getByRole("button", { name: "Batal" })).toBeDisabled();
    fireEvent.keyDown(dialog, { key: "Escape" });
    fireEvent(dialog, new Event("cancel", { cancelable: true }));
    fireEvent.mouseDown(dialog);
    fireEvent.click(dialog);
    expect(onCancel).not.toHaveBeenCalled();
  });

  it("disables Simpan and Reset kotak when sourceFailed is true while keeping Batal enabled", () => {
    const { onSave } = renderModal({ sourceFailed: true, error: "Gambar tidak bisa dimuat." });
    const saveButton = screen.getByRole("button", { name: "Simpan" });
    const resetButton = screen.getByRole("button", { name: "Reset kotak" });
    expect(saveButton).toBeDisabled();
    expect(resetButton).toBeDisabled();
    expect(screen.getByRole("button", { name: "Batal" })).toBeEnabled();
    fireEvent.click(saveButton);
    expect(onSave).not.toHaveBeenCalled();
  });
});
