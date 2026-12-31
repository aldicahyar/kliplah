import { cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { SubtitleLine } from "../api/clips";
import { LineProps } from "../editor/properties/LineProps";
import { renderWithClient } from "./animationPickerHelpers";

const LINE: SubtitleLine = { id: 7, start: 0, end: 2, text: "harga beras naik", marks: [{ i: 1, by: "auto" }] };

function setup(mode: string, line = LINE, locked = false) {
  const dispatch = vi.fn();
  const view = renderWithClient(
    <LineProps
      line={line} number={3} docStyle={{ subtitle: { mode } }} language="id" textLanguage="id" locked={locked}
      dispatch={dispatch} onOpenStyle={vi.fn()}
    />,
  );
  return { dispatch, ...view };
}
const colors = () => within(screen.getByRole("group", { name: "Warna baris" }));

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("fetch", vi.fn(() => Promise.resolve(new Response("[]"))));
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("offers the words of the line in keyword mode only", () => {
  const { dispatch } = setup("keyword");
  const words = within(screen.getByRole("group", { name: "Kata kunci baris 3" }));
  expect(words.getByRole("button", { name: "beras" })).toHaveAttribute("aria-pressed", "true");
  fireEvent.click(words.getByRole("button", { name: "naik" }));
  expect(dispatch).toHaveBeenCalledExactlyOnceWith({ type: "toggleLineWord", id: 7, index: 2, word: "naik" });
  cleanup();
  setup("line");
  expect(screen.queryByRole("group", { name: "Kata kunci baris 3" })).toBeNull();
});

it("shows and sets the color of the line in every mode", () => {
  const { dispatch } = setup("line", { ...LINE, color: "#FF8FC7" });
  expect(colors().getAllByRole("button").map((b) => [b.textContent || b.getAttribute("aria-label"), b.ariaPressed ?? b.getAttribute("aria-pressed")])).toEqual([
    ["Ikuti gaya", "false"], ["Putih", "false"], ["Merah muda", "true"], ["Biru muda", "false"], ["Kuning", "false"],
  ]);
  fireEvent.click(colors().getByRole("button", { name: "Kuning" }));
  fireEvent.click(colors().getByRole("button", { name: "Ikuti gaya" }));
  expect(dispatch.mock.calls).toEqual([
    [{ type: "setLineColor", id: 7, color: "#FFE14D" }],
    [{ type: "setLineColor", id: 7, color: null }],
  ]);
});

it("picking a free color is one step, also when the panel closes right away", () => {
  const { dispatch, unmount } = setup("line");
  const input = colors().getByLabelText("Warna bebas");
  fireEvent.change(input, { target: { value: "#112233" } });
  fireEvent.change(input, { target: { value: "#445566" } });
  expect(dispatch).not.toHaveBeenCalled();
  vi.advanceTimersByTime(400);
  expect(dispatch.mock.calls).toEqual([[{ type: "setLineColor", id: 7, color: "#445566" }]]);
  fireEvent.change(input, { target: { value: "#778899" } });
  unmount();
  expect(dispatch).toHaveBeenLastCalledWith({ type: "setLineColor", id: 7, color: "#778899" });
  expect(dispatch).toHaveBeenCalledTimes(2);
});

it("is locked while the clip renders", () => {
  setup("keyword", LINE, true);
  expect(screen.getByRole("button", { name: "beras" })).toBeDisabled();
  expect(colors().getByRole("button", { name: "Putih" })).toBeDisabled();
  expect(colors().getByLabelText("Warna bebas")).toBeDisabled();
});
