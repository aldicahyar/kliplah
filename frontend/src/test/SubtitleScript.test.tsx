import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { Profiler, useReducer } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SubtitleLine } from "../api/clips";
import { DEFAULT_AUDIO } from "../editor/audio/clipAudio";
import { reduceDoc, type DocContext, type EditAction, type EditDoc } from "../editor/doc";
import { SubtitleScript } from "../editor/library/SubtitleScript";
import * as tokens from "../lib/subtitleTokens";

const CTX: DocContext = { duration: 10, language: "id", boundaries: [], hasFacecam: false, autoLayout: null };
const LINES: SubtitleLine[] = [
  { id: 1, start: 0, end: 2, text: "harga beras naik", words: [{ w: "harga", start: 0, end: 1 }] },
  { id: 2, start: 2, end: 4, text: "warga resah" },
];
const DOC: EditDoc = {
  aspect: "9:16", hook_text: "", hook_marks: [], pieces: [], layout_segments: [], effects: [], overlays: [],
  audio: DEFAULT_AUDIO, source_label_on: false, source_credit_on: false, cover: null, bumpers: null,
  style: {}, subtitles: LINES,
};

let doc: EditDoc = DOC;

function Script({ keywordMode, playerTime = 0, locked = false }: {
  keywordMode: boolean; playerTime?: number; locked?: boolean;
}) {
  const [state, dispatch] = useReducer((old: EditDoc, action: EditAction) => reduceDoc(old, action, CTX), DOC);
  doc = state;
  return (
    <SubtitleScript
      subtitles={state.subtitles} keywordMode={keywordMode} ctx={CTX} locked={locked} playerTime={playerTime}
      selection={null} onSelect={noop} seek={noop} dispatch={dispatch}
    />
  );
}
function noop() {}
const words = (n: number) => within(screen.getByRole("group", { name: `Kata kunci baris ${n}` }));

afterEach(() => vi.restoreAllMocks());

describe("words in the subtitle list", () => {
  it("are buttons in keyword mode only", () => {
    const { container, rerender } = render(<Script keywordMode={false} />);
    expect(screen.queryByRole("group", { name: "Kata kunci baris 1" })).toBeNull();
    expect(container.querySelector(".editor-script-words")).toHaveTextContent("harga");
    rerender(<Script keywordMode />);
    expect(words(1).getAllByRole("button")).toHaveLength(3);
    expect(container.querySelector(".editor-script-words")).toBeNull();
  });

  it("mark and unmark a word without editing the line", () => {
    render(<Script keywordMode />);
    fireEvent.click(words(1).getByRole("button", { name: "beras" }));
    expect(doc.subtitles[0].marks).toEqual([{ i: 1, by: "user" }]);
    expect(screen.queryByText("DISUNTING")).toBeNull();
    fireEvent.click(words(1).getByRole("button", { name: "beras" }));
    expect("marks" in doc.subtitles[0]).toBe(false);
  });

  it("a click right after typing saves the text and marks no other word", () => {
    render(<Script keywordMode />);
    const input = screen.getByRole("textbox", { name: "Teks baris 1" });
    const clicked = words(1).getByRole("button", { name: "beras" });
    act(() => input.focus());
    fireEvent.change(input, { target: { value: "sekarang harga beras naik" } });
    // The browser takes the focus away on mouse down, and sends the click afterwards.
    act(() => input.blur());
    if (clicked.isConnected) fireEvent.click(clicked);
    expect(doc.subtitles[0].text).toBe("sekarang harga beras naik");
    expect(doc.subtitles[0].marks).toBeUndefined();
  });

  it("are not drawn again while the video plays", () => {
    const split = vi.spyOn(tokens, "tokenizeSubtitle");
    const draws = vi.fn();
    const ui = (playerTime: number) => (
      <Profiler id="script" onRender={draws}>
        <Script keywordMode playerTime={playerTime} />
      </Profiler>
    );
    const { rerender } = render(ui(0));
    expect(split).toHaveBeenCalled();
    split.mockClear();
    rerender(ui(0.5));
    rerender(ui(2.5));
    expect(draws.mock.calls.length).toBeGreaterThan(1);
    expect(split).not.toHaveBeenCalled();
  });
});

describe("line color in the subtitle list", () => {
  it.each([true, false])("is chosen behind a small button, keyword mode %s", (keywordMode) => {
    render(<Script keywordMode={keywordMode} />);
    const toggle = screen.getByRole("button", { name: "Warna baris 2" });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(toggle);
    const colors = within(screen.getByRole("group", { name: "Pilihan warna baris 2" }));
    fireEvent.click(colors.getByRole("button", { name: "Biru muda" }));
    expect(doc.subtitles.map((line) => line.color)).toEqual([undefined, "#8FD3FF"]);
    expect(doc.subtitles[1].edited).toBeFalsy();
    fireEvent.click(colors.getByRole("button", { name: "Ikuti gaya" }));
    expect("color" in doc.subtitles[1]).toBe(false);
  });

  it("is locked while the clip renders", () => {
    render(<Script keywordMode locked />);
    expect(screen.getByRole("button", { name: "Warna baris 1" })).toBeDisabled();
    expect(words(1).getByRole("button", { name: "beras" })).toBeDisabled();
  });
});
