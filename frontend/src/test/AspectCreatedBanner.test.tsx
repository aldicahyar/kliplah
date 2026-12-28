import { act, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import { AspectCreatedBanner, type AspectCreatedBannerProps } from "../editor/aspect/AspectCreatedBanner";

function bannerTree(overrides: Partial<AspectCreatedBannerProps>) {
  const props: AspectCreatedBannerProps = {
    created: { id: "c new", aspect: "16:9" },
    locked: false,
    flushNow: async () => true,
    onDismiss: vi.fn(),
    ...overrides,
  };
  return (
    <MemoryRouter initialEntries={["/siap-render/c-old/sunting"]}>
      <Routes>
        <Route path="/siap-render/c-old/sunting" element={<AspectCreatedBanner {...props} />} />
        <Route path="/siap-render/:clipId/sunting" element={<p>Editor salinan</p>} />
      </Routes>
    </MemoryRouter>
  );
}

const openLink = () => screen.getByRole("link", { name: "Buka" });

describe("editor/aspect/AspectCreatedBanner", () => {
  it("saves pending edits before opening the copy", async () => {
    const flushNow = vi.fn(async () => true);
    render(bannerTree({ flushNow }));
    expect(screen.getByRole("status")).toHaveTextContent("Klip 16:9 dibuat.");
    expect(openLink()).toHaveAttribute("href", "/siap-render/c%20new/sunting");
    await act(async () => void fireEvent.click(openLink()));
    expect(flushNow).toHaveBeenCalledTimes(1);
    expect(screen.getByText("Editor salinan")).toBeInTheDocument();
  });

  it("stays on the clip when saving fails", async () => {
    render(bannerTree({ flushNow: async () => false }));
    await act(async () => void fireEvent.click(openLink()));
    expect(openLink()).toBeInTheDocument();
  });

  it("opens the copy when the clip becomes locked while the save is pending", async () => {
    let finishSave: (ok: boolean) => void = () => undefined;
    const flushNow = () => new Promise<boolean>((done) => (finishSave = done));
    const { rerender } = render(bannerTree({ flushNow }));
    fireEvent.click(openLink());
    rerender(bannerTree({ flushNow, locked: true }));
    await act(async () => finishSave(false));
    expect(screen.getByText("Editor salinan")).toBeInTheDocument();
  });

  it("leaves Ctrl+click to the browser", () => {
    const flushNow = vi.fn(async () => true);
    render(bannerTree({ flushNow }));
    let takenOver = true;
    const recordThenStop = (event: Event) => {
      takenOver = event.defaultPrevented;
      event.preventDefault(); // jsdom cannot navigate
    };
    window.addEventListener("click", recordThenStop, { once: true });
    fireEvent.click(openLink(), { ctrlKey: true });
    expect(takenOver).toBe(false);
    expect(flushNow).not.toHaveBeenCalled();
  });

  it("closes from Tutup", () => {
    const onDismiss = vi.fn();
    render(bannerTree({ onDismiss }));
    fireEvent.click(screen.getByRole("button", { name: "Tutup" }));
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });
});
