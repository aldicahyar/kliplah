import { render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import { animStyle, inOutAnimState } from "../editor/stage/AnimatedCaption";
import { AnimatedTextOverlay } from "../editor/stage/AnimatedTextOverlay";
import { duration } from "../editor/textAnimation";

it("applies the in state and inner box", () => {
  render(
    <AnimatedTextOverlay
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
