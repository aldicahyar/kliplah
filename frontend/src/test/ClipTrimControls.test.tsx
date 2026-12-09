import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { ClipTrimControls } from "../components/ClipTrimControls";
import type { NormalizedPiece, TranscriptSentence } from "../lib/clipPreview";

const SENTENCES: TranscriptSentence[] = [
  { i: 0, start: 0, end: 10, text: "Satu." },
  { i: 1, start: 10, end: 25, text: "Dua." },
  { i: 2, start: 25, end: 40, text: "Tiga." },
];

describe("ClipTrimControls", () => {
  it("disables buttons when nudgeBound returns null and shows duration warning", () => {
    const pieces: NormalizedPiece[] = [{ projectId: "p1", start: 0, end: 25 }];
    render(
      <ClipTrimControls
        pieces={pieces}
        sentences={SENTENCES}
        durationSec={25}
        projectMinSec={30}
        projectMaxSec={90}
        onNudge={vi.fn()}
        onReset={vi.fn()}
        canReset={false}
        error={null}
      />,
    );

    expect(screen.getByText("BATAS KLIP")).toBeInTheDocument();
    expect(screen.getByText("00:00,0 - 00:25,0 · 25 dtk")).toBeInTheDocument();
    expect(screen.getByText("Durasi di luar batas project (30-90 dtk).")).toBeInTheDocument();

    expect(screen.getByRole("button", { name: "Tambah awal 1 kalimat" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Tambah awal 0,5 detik" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Tambah akhir 1 kalimat" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Tambah akhir 0,5 detik" })).toBeDisabled();
    expect(screen.queryByRole("button", { name: "Kembalikan" })).not.toBeInTheDocument();
  });

  it("shows Kembalikan only when canReset is true and calls onNudge/onReset", async () => {
    const user = userEvent.setup();
    const onNudge = vi.fn();
    const onReset = vi.fn();
    const pieces: NormalizedPiece[] = [{ projectId: "p1", start: 10, end: 40 }];

    render(
      <ClipTrimControls
        pieces={pieces}
        sentences={SENTENCES}
        durationSec={60}
        projectMinSec={30}
        projectMaxSec={90}
        onNudge={onNudge}
        onReset={onReset}
        canReset={true}
        error="Rentang belum diunduh."
      />,
    );

    await user.click(screen.getByRole("button", { name: "Tambah awal 1 kalimat" }));
    expect(onNudge).toHaveBeenCalledWith("start", "sentence+");

    await user.click(screen.getByRole("button", { name: "Kembalikan" }));
    expect(onReset).toHaveBeenCalledTimes(1);

    expect(screen.getByRole("alert")).toHaveTextContent("Rentang belum diunduh.");
  });
});
