import { render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import { animStyle, inOutAnimState } from "../editor/stage/AnimatedCaption";
import { AnimatedTextOverlay } from "../editor/stage/AnimatedTextOverlay";
import { duration, typedCharCount } from "../editor/textAnimation";

it("applies the in state and inner box", () => {
  render(
    <AnimatedTextOverlay
      marks={null}
      text="Halo"
      charCount={4}
      inType="rise"
      outType="none"
      elapsed={0.1}
      total={3}
      reducedMotion={false}
      innerBoxStyle={{ backgroundColor: "rgba(0, 0, 0, 0.6)" }}
    />,
  );
  const span = screen.getByText("Halo");
  const want = animStyle(inOutAnimState("rise", "none", 0.1, 3, 4, false));
  expect(want.transform).toBeTruthy();
  expect(span.style.transform).toBe(want.transform);
  expect(span.style.backgroundColor).toBe("rgba(0, 0, 0, 0.6)");
});

it("typewriter hides the rest of the letters", () => {
  const half = duration("in", "typewriter", { chars: 4 }) / 2;
  render(
    <AnimatedTextOverlay
      marks={null}
      text="Halo"
      charCount={4}
      inType="typewriter"
      outType="none"
      elapsed={half}
      total={3}
      reducedMotion={false}
      innerBoxStyle={null}
    />,
  );
  expect(screen.getByText("lo")).toHaveStyle({ opacity: "0" });
  expect(screen.getByText("Ha")).toBeInTheDocument();
});

it("typewriter shows an emoji whole or not at all", () => {
  const text = "A\u{1F3AE}B";
  const chars = typedCharCount(text);
  expect(chars).toBe(3);
  const perChar = duration("in", "typewriter", { chars }) / chars;
  const hiddenAfter = (letters: number) => {
    const { container, unmount } = render(
      <AnimatedTextOverlay
        marks={null}
        text={text}
        charCount={chars}
        inType="typewriter"
        outType="none"
        elapsed={(letters + 0.5) * perChar}
        total={3}
        reducedMotion={false}
        innerBoxStyle={null}
      />,
    );
    const hidden = container.querySelector(".editor-anim-inner span")?.textContent;
    unmount();
    return hidden;
  };
  expect([0, 1, 2].map(hiddenAfter)).toEqual(["A\u{1F3AE}B", "\u{1F3AE}B", "B"]);
});
