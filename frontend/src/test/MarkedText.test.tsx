import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { titleMarks } from "../editor/keyword/titleMarks";
import { AnimatedTextOverlay } from "../editor/stage/AnimatedTextOverlay";
import { MarkedText } from "../editor/stage/MarkedText";
import { duration, typedCharCount } from "../editor/textAnimation";
import { wrapText } from "../lib/wrapText";

const TITLE = "Harga beras naik lagi";
const RED = "#E53935";
const RED_RGB = "rgb(229, 57, 53)";
const at = (...positions: number[]) => titleMarks(TITLE, positions.map((i) => ({ i, by: "user" })), RED, "id");
const marked = (root: HTMLElement) => Array.from(root.querySelectorAll<HTMLElement>("[data-marked]"));

describe("titleMarks", () => {
  it("is null without a second color, marks, or marked words", () => {
    expect(titleMarks(TITLE, [{ i: 1, by: "user" }], null, "id")).toBeNull();
    expect(at()).toBeNull();
    expect(at(9)).toBeNull();
  });
});

describe("MarkedText", () => {
  it("colors the same words after the title is wrapped", () => {
    const wrapped = wrapText(TITLE, 6);
    expect(wrapped).toBe("Harga\nberas\nnaik\nlagi");
    const { container } = render(<MarkedText text={wrapped} marks={at(1, 3)} />);
    expect(container.textContent).toBe(wrapped);
    expect(marked(container).map((el) => el.textContent?.trim())).toEqual(["beras", "lagi"]);
    expect(marked(container)[0].style.color).toBe(RED_RGB);
  });

  it("counts an emoji as one letter", () => {
    const title = "\u{1F525} panas";
    const { container } = render(
      <MarkedText text={title} marks={titleMarks(title, [{ i: 1, by: "user" }], RED, "id")} />,
    );
    expect(marked(container).map((el) => el.textContent)).toEqual(["panas"]);
  });

  it("adds nothing without marks", () => {
    expect(render(<MarkedText text={TITLE} marks={null} />).container.innerHTML).toBe(TITLE);
  });
});

it("typing in the middle of a marked word colors only the letters shown so far", () => {
  const chars = typedCharCount(TITLE);
  const perChar = duration("in", "typewriter", { chars }) / chars;
  const { container } = render(
    <AnimatedTextOverlay
      text={TITLE} marks={at(1)} charCount={chars} inType="typewriter" outType="none"
      elapsed={8.5 * perChar} total={20} reducedMotion={false} innerBoxStyle={null}
    />,
  );
  const [word] = marked(container);
  expect(marked(container)).toHaveLength(1);
  expect("beras".startsWith(word.textContent ?? "-")).toBe(true);
  expect(word.textContent).not.toBe("beras");
  expect(container.textContent).toBe(TITLE);
});
