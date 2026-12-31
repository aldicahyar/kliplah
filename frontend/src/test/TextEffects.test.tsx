import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { CaptionAnimation, SubtitleLine } from "../api/clips";
import { resolveEmphasis, shadowOffset } from "../editor/emphasis";
import { AnimatedTextOverlay } from "../editor/stage/AnimatedTextOverlay";
import { StageCaption } from "../editor/stage/StageCaption";
import { TextEffects, toTextEffectStyle } from "../editor/stage/TextEffects";
import { shadowFilter } from "../editor/stage/textOverlayStyle";
import { previewStyleFromEffective, type TextEffectStyle } from "../lib/clipPreview";

vi.mock("../api/system", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../api/system")>()),
  useFonts: () => ({ data: [] }),
}));

const CQH_PER_PX = 100 / 1920;
const NONE: CaptionAnimation = { mode: "none", type: "pop" };
const LINE: SubtitleLine = {
  id: 1,
  start: 0.5,
  end: 2,
  text: "satu dua tiga",
  edited: false,
  words: [
    { w: "satu", start: 0.5, end: 0.8 },
    { w: "dua", start: 0.8, end: 1.2 },
    { w: "tiga", start: 1.5, end: 2 },
  ],
};

function parseCqh(value: string): number {
  const match = /([-\d.]+)cqh/.exec(value);
  if (!match) throw new Error(`cqh not found in ${value}`);
  return Number(match[1]);
}

describe("TextEffects and hook/caption glow preview (V19c Task 7)", () => {
  it("reads glow, softness and true outline width", () => {
    const preview = previewStyleFromEffective({
      subtitle: {
        outline_width: 8,
        glow: { enabled: true, color: "#00B7FF", strength: 0.75, size: 12 },
        shadow: { enabled: true, color: "#112233", opacity: 0.7, distance: 6, softness: 10 },
      },
      hook: {
        outline_width: 7,
        box: { enabled: true, filled: true },
        glow: { enabled: true, color: "#5BD600", strength: 1, size: 16 },
        shadow: { enabled: false },
      },
    });
    expect(preview.subtitle.assOutlinePx).toBe(8);
    expect(preview.subtitle.glow).toEqual({ color: "#00B7FF", strength: 0.75, size: 12 });
    expect(preview.subtitle.shadow).toEqual({
      color: "#112233",
      opacity: 0.7,
      distance: 6,
      softness: 10,
    });
    expect(preview.hook.assOutlinePx).toBe(0);
    expect(preview.hook.glow).toEqual({ color: "#5BD600", strength: 1, size: 16 });
    expect(preview.hook.shadow).toBeNull();
  });

  it("glow draws one blurred copy behind the text", () => {
    const effects: TextEffectStyle = {
      shadow: null,
      glow: { color: "#00B7FF", strength: 0.8, size: 12 },
      assOutlinePx: 8,
    };
    const { container } = render(<TextEffects effects={effects}>Halo</TextEffects>);
    const copies = container.querySelectorAll<HTMLElement>("[data-text-copy]");
    expect(copies).toHaveLength(1);
    const glow = copies[0];
    expect(glow).toHaveAttribute("data-text-copy", "glow");
    expect(parseCqh(glow.style.filter)).toBeCloseTo(10.2 * CQH_PER_PX, 3);
    expect(parseCqh(glow.style.getPropertyValue("--copy-spread"))).toBeCloseTo(10 * CQH_PER_PX, 3);
    expect(parseCqh(glow.style.getPropertyValue("--copy-outline"))).toBeCloseTo(8 * CQH_PER_PX, 3);
    expect(glow.style.opacity).toBe("0.8");
    const wrapper = glow.parentElement;
    expect(wrapper?.lastElementChild).toHaveStyle({ position: "relative" });
  });

  it("soft shadow is a copy, hard shadow stays a drop-shadow", () => {
    const soft = { color: "#000000", opacity: 0.7, distance: 6, softness: 10 };
    const hard = { color: "#000000", opacity: 0.7, distance: 6, softness: 0 };
    expect(shadowFilter(soft)).toBeUndefined();
    expect(shadowFilter(hard)).toContain("drop-shadow(");

    const softView = render(
      <TextEffects effects={{ shadow: soft, glow: null, assOutlinePx: 0 }}>Teks</TextEffects>,
    );
    expect(softView.container.querySelectorAll("[data-text-copy='shade']")).toHaveLength(1);
    expect(softView.container.querySelector("[data-text-shadow]")).toBeNull();
    softView.unmount();

    const hardView = render(
      <TextEffects effects={{ shadow: hard, glow: null, assOutlinePx: 0 }}>Teks</TextEffects>,
    );
    expect(hardView.container.querySelectorAll("[data-text-copy]")).toHaveLength(0);
    expect(hardView.container.querySelector("[data-text-shadow]")).not.toBeNull();
  });

  it("shade copy comes before glow copy", () => {
    const effects: TextEffectStyle = {
      shadow: { color: "#000000", opacity: 0.7, distance: 6, softness: 10 },
      glow: { color: "#00B7FF", strength: 1, size: 12 },
      assOutlinePx: 0,
    };
    const { container } = render(<TextEffects effects={effects}>Teks</TextEffects>);
    const kinds = [...container.querySelectorAll<HTMLElement>("[data-text-copy]")].map(
      (el) => el.dataset.textCopy,
    );
    expect(kinds).toEqual(["shade", "glow"]);
  });

  it("soft shadow with distance 0 is drawn", () => {
    const effects: TextEffectStyle = {
      shadow: { color: "#000000", opacity: 0.7, distance: 0, softness: 10 },
      glow: null,
      assOutlinePx: 0,
    };
    const { container } = render(<TextEffects effects={effects}>Teks</TextEffects>);
    const shade = container.querySelector<HTMLElement>("[data-text-copy='shade']");
    expect(shade).not.toBeNull();
    expect(parseCqh(shade?.style.filter ?? "")).toBeCloseTo(8.5 * CQH_PER_PX, 3);
    expect(shade?.style.transform).toBe("");
  });

  it("copies are hidden from assistive tech and pointer events", () => {
    const effects: TextEffectStyle = {
      shadow: { color: "#000000", opacity: 0.7, distance: 6, softness: 10 },
      glow: { color: "#00B7FF", strength: 1, size: 12 },
      assOutlinePx: 4,
    };
    const { container } = render(
      <button type="button">
        <TextEffects effects={effects}>Klik saya</TextEffects>
      </button>,
    );
    // Accessible name collapses aria-hidden copies, so the button is announced once.
    expect(screen.getByRole("button", { name: "Klik saya" })).toBeInTheDocument();
    const copies = [...container.querySelectorAll<HTMLElement>("[data-text-copy]")];
    expect(copies).toHaveLength(2);
    for (const copy of copies) {
      expect(copy).toHaveAttribute("aria-hidden", "true");
      expect(copy.style.pointerEvents).toBe("none");
    }
  });

  it("hook shadow keeps its distance while the hook is scaled", () => {
    const { hook } = previewStyleFromEffective({
      hook: {
        shadow: { enabled: true, color: "#000000", opacity: 0.8, distance: 20, softness: 0 },
      },
    });
    const { container } = render(
      <AnimatedTextOverlay
        marks={null}
        text="Judul"
        charCount={5}
        inType="zoom"
        outType="none"
        elapsed={0.03}
        total={3}
        reducedMotion={false}
        innerBoxStyle={null}
        effects={toTextEffectStyle(hook)}
      />,
    );
    const filterEl = container.querySelector<HTMLElement>("[data-text-shadow]");
    expect(filterEl).not.toBeNull();
    const expectedOffset = `${(shadowOffset(20) * CQH_PER_PX).toFixed(4)}cqh`;
    expect(filterEl?.style.filter).toContain(expectedOffset);
    let ancestor: HTMLElement | null = filterEl;
    while (ancestor) {
      expect(ancestor.style.transform).toBe("");
      ancestor = ancestor.parentElement;
    }
    const motionEl = filterEl?.querySelector<HTMLElement>(".editor-anim-inner");
    expect(motionEl?.style.transform).toContain("scale(");
  });

  it("hook box, copies and text fade with the same opacity", () => {
    const { hook } = previewStyleFromEffective({
      hook: {
        shadow: { enabled: true, color: "#000000", opacity: 0.7, distance: 6, softness: 10 },
        glow: { enabled: true, color: "#00B7FF", strength: 0.9, size: 12 },
      },
    });
    const { container } = render(
      <AnimatedTextOverlay
        marks={null}
        text="Judul"
        charCount={5}
        inType="fade"
        outType="none"
        elapsed={0}
        total={3}
        reducedMotion={false}
        innerBoxStyle={null}
        boxLayer={<svg data-testid="box" />}
        effects={toTextEffectStyle(hook)}
      />,
    );
    expect(screen.getByTestId("box").parentElement).toHaveStyle({ opacity: "0" });
    const copies = [...container.querySelectorAll<HTMLElement>("[data-text-copy]")];
    expect(copies).toHaveLength(2);
    for (const copy of copies) {
      expect(copy.querySelector(".editor-anim-inner")).toHaveStyle({ opacity: "0" });
    }
    expect(container.querySelector("[data-text-shadow]")).toBeNull();
    expect(container.querySelectorAll(".editor-anim-inner")).toHaveLength(4);
    expect([...container.querySelectorAll<HTMLElement>(".editor-anim-inner")].every((el) => el.style.opacity === "0")).toBe(true);
  });

  it("active word on a highlight box drops the outline of its copy", () => {
    const preview = previewStyleFromEffective({
      subtitle: {
        mode: "highlight_word",
        outline_width: 8,
        highlight_box: { enabled: true, color: "#FFD21F", padding: 10 },
        glow: { enabled: true, color: "#00B7FF", strength: 1, size: 12 },
        animation: NONE,
      },
    });
    const { container } = render(
      <StageCaption
        line={LINE}
        clipAnimation={NONE}
        outTime={1}
        style={{
          fontFamily: preview.fontFamily,
          size: preview.subtitle.assSize,
          color: preview.subtitle.color,
          highlightColor: preview.subtitle.highlightColor,
          mode: preview.subtitle.mode,
          uppercase: false,
          languageMode: "target",
        }}
        language="id"
        reducedMotion={false}
        emphasis={resolveEmphasis(preview.subtitle, NONE)} keyword={null}
        effects={toTextEffectStyle(preview.subtitle)}
      />,
    );
    const activeCopyWord = container.querySelector<HTMLElement>(
      "[data-text-copy='glow'] [data-word-index='1']",
    );
    expect(activeCopyWord?.style.getPropertyValue("--copy-outline")).toBe("0cqh");
    const otherCopyWord = container.querySelector<HTMLElement>(
      "[data-text-copy='glow'] [data-word-index='0']",
    );
    expect(otherCopyWord?.style.getPropertyValue("--copy-outline")).toBe("");
    // Highlight box itself must stay outside the glow copy.
    expect(container.querySelector("[data-text-copy='glow'] svg")).toBeNull();
  });

  it("no effects keeps the previous markup", () => {
    const { container } = render(<TextEffects effects={null}>Polos</TextEffects>);
    expect(container.innerHTML).toBe("Polos");
    const empty: TextEffectStyle = { shadow: null, glow: null, assOutlinePx: 8 };
    const second = render(<TextEffects effects={empty}>Polos</TextEffects>);
    expect(second.container.innerHTML).toBe("Polos");
  });
});
