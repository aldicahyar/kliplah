import { fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import type { SubtitleLine } from "../api/clips";
import type { TextMark } from "../editor/keyword/textMarks";
import { BoxColors } from "../editor/library/keyword/BoxColors";
import { KeywordPanel } from "../editor/library/keyword/KeywordPanel";
import { keywordControls } from "./keywordControls";

const line = (id: number, ...positions: number[]): SubtitleLine => ({
  id, start: id, end: id + 1, text: "satu dua tiga empat",
  marks: positions.map((i): TextMark => ({ i, by: "auto" })),
});

describe("KeywordPanel", () => {
  it("offers to mark a clip without keywords", () => {
    const keywords = keywordControls(vi.fn());
    render(<KeywordPanel subtitles={[line(1)]} locked={false} keywords={keywords} />);
    expect(screen.getByText("Klip ini belum punya kata kunci.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Tandai otomatis" }));
    expect(keywords.suggestNow).toHaveBeenCalledExactlyOnceWith("all");
  });

  it("counts neighbouring words as one keyword", () => {
    render(<KeywordPanel subtitles={[line(1, 0, 1, 3), line(2, 2)]} locked={false} keywords={keywordControls()} />);
    expect(
      screen.getByText("3 kata kunci. Klik kata di daftar subtitel untuk mengubahnya."),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Tandai otomatis" })).toBeNull();
  });

  it.each([
    [true, false],
    [false, true],
  ])("cannot start twice or while the clip renders (locked %s, busy %s)", (locked, busy) => {
    render(<KeywordPanel subtitles={[]} locked={locked} keywords={{ ...keywordControls(), busy }} />);
    expect(screen.getByRole("button", { name: "Tandai otomatis" })).toBeDisabled();
  });
});

describe("BoxColors", () => {
  const commit = vi.fn();
  function Harness({ start }: { start: string[] }) {
    const [colors, setColors] = useState(start);
    return <BoxColors colors={colors} locked={false} onPreview={setColors} onCommit={commit} />;
  }
  const values = () => screen.queryAllByLabelText(/^Warna kotak \d$/).map((input) => input.getAttribute("value"));

  it("is off by default and fills three colors when turned on", () => {
    render(<Harness start={[]} />);
    expect(values()).toEqual([]);
    fireEvent.click(screen.getByRole("checkbox", { name: "Ganti warna tiap kata kunci" }));
    expect(commit).toHaveBeenLastCalledWith(["#FFD21F", "#FF8FC7", "#8FD3FF"]);
    expect(values()).toHaveLength(3);
    fireEvent.click(screen.getByRole("checkbox", { name: "Ganti warna tiap kata kunci" }));
    expect(commit).toHaveBeenLastCalledWith([]);
  });

  it("keeps between two and six colors", () => {
    render(<Harness start={["#111111", "#222222", "#333333"]} />);
    fireEvent.click(screen.getByRole("button", { name: "Hapus warna kotak 1" }));
    expect(commit).toHaveBeenLastCalledWith(["#222222", "#333333"]);
    screen.getAllByRole("button", { name: /^Hapus/ }).forEach((button) => expect(button).toBeDisabled());
    for (let i = 0; i < 4; i += 1) fireEvent.click(screen.getByRole("button", { name: "Tambah warna" }));
    expect(values()).toHaveLength(6);
    expect(screen.queryByRole("button", { name: "Tambah warna" })).toBeNull();
  });
});
