import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { textWidth } from "../editor/captionLayout";
import { CaptionSample } from "../editor/picker/CaptionSample";
import { OverlayObjectSample } from "../editor/picker/OverlayObjectSample";
import { HookSample, LabelSample } from "../editor/picker/TextOverlaySample";
import { animStyle } from "../editor/stage/AnimatedCaption";
import { screenSpaceInnerStyle } from "../editor/stage/StageShape";
import { stateAt } from "../editor/textAnimation";
import type { Overlay } from "../lib/overlayEdit";

const BOX = { enabled: true, color: "#112233", opacity: 0.5, padding: 20 };
const DOC_STYLE = {
  font: { family: "Poppins" },
  subtitle: { size: 104, highlight_color: "#00FF00", language_mode: "bilingual" },
  hook: { size: 84, box: BOX },
};

beforeEach(() => {
  vi.stubGlobal("fetch", vi.fn(() => Promise.resolve(new Response("[]"))));
});

function draw(node: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}>{node}</QueryClientProvider>);
}

function caption(mode: "none" | "word" | "active", type: string, timeS: number | null) {
  draw(
    <CaptionSample
      docStyle={DOC_STYLE}
      text="satu dua tiga"
      language="id"
      animation={{ mode, type }}
      styleMode="highlight_word"
      timeS={timeS}
    />,
  );
}

function overlay(patch: Partial<Overlay>): Overlay {
  return {
    id: "o1",
    type: "label",
    start: 4,
    end: 9,
    x: 0.2,
    y: 0.8,
    rotation: 0,
    style: {},
    ...patch,
  };
}

describe("CaptionSample", () => {
  it("matches the stage engine at a fixed time", () => {
    caption("word", "rise", 0.55);
    const want = animStyle(stateAt("word", "rise", 0.55 - 0.45, { chars: 3 }));
    expect(want.transform).toBeTruthy();
    expect(screen.getByText("dua").style.transform).toBe(want.transform);
    expect(screen.getByText("dua")).toHaveStyle({ color: "#00FF00" });
  });

  it("active sweep fills the spoken word", () => {
    caption("active", "sweep", 0.675);
    const copies = screen.getAllByText("dua");
    expect(copies.map((el) => el.style.clipPath)).toContain("inset(0 50% 0 0)");
  });

  it("reduced motion still frame: first word done, second halfway, third hidden", () => {
    caption("word", "zoom", null);
    expect(screen.getByText("satu").style.transform).toBe("");
    expect(screen.getByText("dua").style.transform).toMatch(/scale/);
    expect(screen.getByText("tiga")).toHaveStyle({ opacity: "0" });
  });

  it("draws the box around the same rows as the wrapped text", () => {
    const family = "Montserrat ExtraBold";
    const { container } = draw(
      <CaptionSample
        docStyle={{ font_family: family, subtitle: { size: 104, uppercase: false, box: BOX } }}
        text="ini itu sembilan lima tiga sekali enam"
        language="id"
        animation={{ mode: "none", type: "pop" }}
        styleMode="line"
        timeS={null}
      />,
    );
    const rows = Array.from(container.querySelectorAll("[data-boxed-row]"));
    expect(rows.length).toBeGreaterThan(1);
    const widths = rows.map((row) => textWidth(row.textContent ?? "", family, 104) + 2 * BOX.padding);
    const contours = (container.querySelector("svg.editor-text-box-layer path")?.getAttribute("d") ?? "")
      .split("M")
      .slice(1)
      .map((part) => (part.match(/-?[0-9.]+/g) ?? []).map(Number).filter((_, i) => i % 2 === 0));
    const boxWidths = contours.map((xs) => Math.max(...xs) - Math.min(...xs));
    expect(boxWidths).toHaveLength(rows.length);
    boxWidths.forEach((width, i) => expect(Math.abs(width - widths[i])).toBeLessThanOrEqual(1));
  });
});

describe("HookSample and LabelSample", () => {
  const hook = (type: string, timeS: number | null, direction: "in" | "out" = "in") =>
    draw(
      <HookSample
        marks={null}
        docStyle={DOC_STYLE}
        text="Judul"
        direction={direction}
        type={type}
        timeS={timeS}
      />,
    );

  it("renders the vector box with animated text and without CSS background", () => {
    const animated = hook("pop", 0.05);
    const animInner = screen.getByText("Judul").parentElement;
    expect(animInner?.style.transform).not.toBe("");
    const animPath = animInner?.querySelector("svg path");
    expect(animPath?.getAttribute("fill")).toBe("#112233");
    expect(animPath?.getAttribute("fill-opacity")).toBe("0.5");
    expect(screen.getByText("Judul").style.backgroundColor).toBe("");
    expect(animInner?.style.backgroundColor).toBe("");
    animated.unmount();

    hook("none", 0.05);
    const staticInner = screen.getByText("Judul").parentElement;
    expect(staticInner?.style.transform).toBe("");
    const staticPath = staticInner?.querySelector("svg path");
    expect(staticPath?.getAttribute("fill")).toBe("#112233");
    expect(staticPath?.getAttribute("fill-opacity")).toBe("0.5");
    expect(screen.getByText("Judul").style.backgroundColor).toBe("");
    expect(staticInner?.style.backgroundColor).toBe("");
  });

  it("typewriter still frame shows half the letters", () => {
    draw(
      <LabelSample
        docStyle={DOC_STYLE}
        overlay={overlay({ style: { size: 48, color: "#FF0000" } })}
        text="abcd"
        direction="in"
        type="typewriter"
        timeS={null}
      />,
    );
    expect(screen.getByText("cd")).toHaveStyle({ opacity: "0" });
    expect(screen.getByText("ab").parentElement).toHaveStyle({ color: "#FF0000" });
  });

  it("out sample is still, then leaves", () => {
    const early = hook("fade", 0.2, "out");
    expect(screen.getByText("Judul").style.opacity).toBe("");
    early.unmount();
    hook("fade", 1.75, "out");
    expect(Number(screen.getByText("Judul").style.opacity)).toBeLessThan(1);
  });
});

describe("OverlayObjectSample", () => {
  it("draws a shape with the stage engine", () => {
    draw(
      <OverlayObjectSample
        overlay={overlay({
          type: "shape",
          rotation: 30,
          style: { shape: "rect", w: 300, h: 100, opacity: 0.8 },
        })}
        direction="in"
        type="slide_left"
        timeS={0.1}
      />,
    );
    const inner = screen.getByRole("group", { name: "Bentuk: Kotak" }).firstElementChild;
    const want = screenSpaceInnerStyle(30, 0.8, "slide_left", "none", 0.1, 1.8, false);
    expect(want.transform).toMatch(/translate/);
    expect(inner).toHaveStyle({ transform: want.transform, opacity: String(want.opacity) });
  });

  it("keeps a sticker centred with its own look and ignores keyframes", () => {
    const at = (t: number) => ({ t, x: 0.1, y: 0.1, scale: 2, opacity: 1, ease: "linear" });
    draw(
      <OverlayObjectSample
        overlay={overlay({
          type: "sticker",
          rotation: 15,
          source: { kind: "emoji", emoji: "😀" },
          style: { size: 200, opacity: 0.5, keyframes: [at(0), at(1)] },
        })}
        direction="in"
        type="none"
        timeS={0}
      />,
    );
    const group = screen.getByRole("group", { name: "Stiker 😀" });
    expect(group).toHaveStyle({ left: "50%", top: "50%" });
    expect(group.style.transform).toContain("rotate(-15deg)");
    expect(group.firstElementChild).toHaveStyle({ opacity: "0.5" });
  });
});
