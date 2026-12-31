import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { WordButtons, type WordButtonsProps } from "../editor/library/keyword/WordButtons";

function setup(patch: Partial<WordButtonsProps> = {}) {
  const onToggle = vi.fn();
  render(
    <WordButtons
      label="Kata kunci baris 1" text="harga beras naik" language="id" marks={[{ i: 1, by: "auto" }]}
      locked={false} onToggle={onToggle} {...patch}
    />,
  );
  return onToggle;
}
const pressed = () => screen.getAllByRole("button").map((word) => word.getAttribute("aria-pressed"));

it("shows every word as a button that tells whether it is marked", () => {
  const onToggle = setup();
  expect(screen.getByRole("group", { name: "Kata kunci baris 1" })).toBeInTheDocument();
  expect(pressed()).toEqual(["false", "true", "false"]);
  fireEvent.click(screen.getByRole("button", { name: "naik" }));
  expect(onToggle).toHaveBeenCalledExactlyOnceWith(2, "naik");
});

it("splits a language without spaces like the render", () => {
  setup({ text: "米が 高い", language: "ja", marks: undefined });
  expect(screen.getAllByRole("button").map((word) => word.textContent)).toEqual(["米", "が", "高", "い"]);
});

it("is locked while the clip renders", () => {
  setup({ locked: true });
  screen.getAllByRole("button").forEach((word) => expect(word).toBeDisabled());
});

it("uses native buttons, so Space and Enter mark a focused word", () => {
  setup();
  screen.getAllByRole("button").forEach((word) => {
    expect(word.tagName).toBe("BUTTON");
    expect(word).toHaveAttribute("type", "button");
    word.focus();
    expect(word).toHaveFocus();
  });
});
