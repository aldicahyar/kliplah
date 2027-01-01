import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NamePicker } from "../editor/names/NamePicker";
import type { LayoutSegment } from "../lib/layoutEdit";

const SHOTS = {
  state: "done",
  shots: [
    { id: 0, start: 0, end: 4, similar: [1], picture_url: "/img/0" },
    { id: 1, start: 4, end: 8, similar: [0], picture_url: "/img/1" },
  ],
};

function renderPicker(
  segment: LayoutSegment,
  segments: LayoutSegment[],
  {
    onApply = vi.fn(),
    onClose = vi.fn(),
    projectNames = { names: [{ name: "Budi Santoso", role: "Dokter anak" }] },
    namesFail = false,
  } = {},
) {
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    const url = String(input);
    if (url.includes("/person-names")) {
      return namesFail
        ? new Response("fail", { status: 500 })
        : new Response(JSON.stringify(projectNames), { status: 200 });
    }
    if (url.includes("/split/shots")) {
      return new Response(JSON.stringify(SHOTS), { status: 200 });
    }
    if (url.includes("/cover/frame")) {
      return new Response(
        JSON.stringify({ source_url: "/frame.jpg", source_w: 1920, source_h: 1080 }),
        { status: 200 },
      );
    }
    return new Response("{}", { status: 200 });
  });

  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={qc}>
      <NamePicker
        clipId="c1"
        projectId="p1"
        pieces={[{ project_id: "p1", start: 0, end: 8 }]}
        segment={segment}
        segments={segments}
        at={1}
        onApply={onApply}
        onClose={onClose}
      />
    </QueryClientProvider>,
  );
  return { onApply, onClose };
}

beforeEach(() => {
  HTMLDialogElement.prototype.showModal = function showModal() {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function close() {
    this.open = false;
  };
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("editor/names/NamePicker", () => {
  it("fills from Pernah dipakai, warns on role without name, preserves ticks during apply, and submits once", async () => {
    const seg0: LayoutSegment = {
      start: 0, end: 4, layout: "face_crop", params: {}, piece_index: 0, user_override: false,
    };
    const seg1: LayoutSegment = {
      start: 4, end: 8, layout: "face_crop", params: {}, piece_index: 0, user_override: false,
    };
    const { onApply } = renderPicker(seg0, [seg0, seg1]);
    await waitFor(() => expect(screen.getByRole("button", { name: /Budi Santoso/ })).toBeInTheDocument());

    fireEvent.change(screen.getByLabelText("Peran"), { target: { value: "Dokter" } });
    expect(screen.getByText("Isi nama dulu.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Pakai di 2 gambar/ })).toBeDisabled();

    fireEvent.click(screen.getByRole("button", { name: /Budi Santoso/ }));
    expect(screen.getByLabelText("Nama")).toHaveValue("Budi Santoso");
    expect(screen.getByLabelText("Peran")).toHaveValue("Dokter anak");

    const applyBtn = screen.getByRole("button", { name: "Pakai di 2 gambar" });
    expect(applyBtn).toBeEnabled();
    fireEvent.click(applyBtn);
    expect(onApply).toHaveBeenCalledTimes(1);
    expect(onApply).toHaveBeenCalledWith(
      [{ name: "Budi Santoso", role: "Dokter anak" }],
      [{ start: 0, end: 4 }, { start: 4, end: 8 }],
    );
  });

  it("handles failed Pernah dipakai gracefully, supports clearing existing names, and closes on Batal/Escape", async () => {
    const named: LayoutSegment = {
      start: 0,
      end: 4,
      layout: "face_crop",
      params: {},
      piece_index: 0,
      user_override: true,
      person: { name: "Rina", role: "" },
    };
    const { onApply, onClose } = renderPicker(named, [named], { namesFail: true });
    await waitFor(() => expect(screen.getByText("Daftar nama gagal dimuat.")).toBeInTheDocument());
    expect(screen.getByLabelText("Nama")).toBeEnabled();

    fireEvent.change(screen.getByLabelText("Nama"), { target: { value: "" } });
    expect(screen.getByRole("button", { name: "Hapus nama di 1 gambar" })).toBeEnabled();

    fireEvent.click(screen.getByRole("button", { name: "Batal" }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onApply).not.toHaveBeenCalled();

    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(2);
  });
});
