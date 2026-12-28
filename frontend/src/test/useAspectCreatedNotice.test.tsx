import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import { NoticeProvider } from "../components/notice/NoticeProvider";
import { useAspectCreatedNotice } from "../editor/aspect/useAspectCreatedNotice";
import type { CreatedAspectClip } from "../editor/aspect/useAspectActions";
import { capsule, queryCapsule } from "./noticeHarness";

const CREATED: CreatedAspectClip = { id: "c new", aspect: "16:9" };

interface HostProps {
  flushNow?: () => Promise<boolean>;
  locked?: boolean;
}

function Editor({ flushNow = async () => true, locked = false }: HostProps) {
  useAspectCreatedNotice({ clipId: "c-old", created: CREATED, locked, flushNow });
  return <p>Editor asal</p>;
}

function Host(props: HostProps) {
  const [open, setOpen] = useState(true);
  return (
    <NoticeProvider>
      <MemoryRouter initialEntries={["/siap-render/c-old/sunting"]}>
        <Routes>
          <Route
            path="/siap-render/c-old/sunting"
            element={open ? <Editor {...props} /> : <p>Editor ditutup</p>}
          />
          <Route path="/siap-render/c%20new/sunting" element={<p>Editor salinan</p>} />
          <Route path="/siap-render/:clipId/sunting" element={<p>Editor salinan</p>} />
        </Routes>
        <button type="button" onClick={() => setOpen(false)}>
          Tutup editor
        </button>
      </MemoryRouter>
    </NoticeProvider>
  );
}

const openButton = () => within(capsule()).getByRole("button", { name: "Buka" });

describe("editor/aspect/useAspectCreatedNotice", () => {
  it("shows Versi 16:9 dibuat with Buka", () => {
    render(<Host />);
    expect(capsule()).toHaveTextContent("Versi 16:9 dibuat");
    expect(openButton()).toBeInTheDocument();
  });

  it("saves pending edits before opening the version", async () => {
    const flushNow = vi.fn(async () => true);
    render(<Host flushNow={flushNow} />);
    await act(async () => void fireEvent.click(openButton()));
    expect(flushNow).toHaveBeenCalledTimes(1);
    expect(screen.getByText("Editor salinan")).toBeInTheDocument();
  });

  it("stays and offers Buka again when saving fails", async () => {
    render(<Host flushNow={async () => false} />);
    await act(async () => void fireEvent.click(openButton()));
    expect(screen.getByText("Editor asal")).toBeInTheDocument();
    expect(capsule()).toHaveTextContent("Versi 16:9 dibuat");
    expect(openButton()).toBeInTheDocument();
  });

  it("opens when the clip becomes locked while the save is pending", async () => {
    let finishSave: (ok: boolean) => void = () => undefined;
    const flushNow = () => new Promise<boolean>((done) => (finishSave = done));
    const { rerender } = render(<Host flushNow={flushNow} />);
    fireEvent.click(openButton());
    rerender(<Host flushNow={flushNow} locked />);
    await act(async () => finishSave(false));
    expect(screen.getByText("Editor salinan")).toBeInTheDocument();
  });

  it.each([true, false])("does nothing once the editor closed during the save (saved: %s)", async (saved) => {
    let finishSave: (ok: boolean) => void = () => undefined;
    const flushNow = () => new Promise<boolean>((done) => (finishSave = done));
    render(<Host flushNow={flushNow} />);
    fireEvent.click(openButton());
    fireEvent.click(screen.getByRole("button", { name: "Tutup editor" }));
    await act(async () => finishSave(saved));
    expect(screen.getByText("Editor ditutup")).toBeInTheDocument();
    expect(queryCapsule()).toBeNull();
  });

  it("dismisses the notice when the editor closes", () => {
    render(<Host />);
    fireEvent.click(screen.getByRole("button", { name: "Tutup editor" }));
    expect(queryCapsule()).toBeNull();
  });
});
