import { screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  IN_TYPE_OPTIONS,
  NEW_IN_TYPE_OPTIONS,
  OUT_TYPE_OPTIONS,
} from "../editor/animationOptions";
import { DEFAULT_AUDIO } from "../editor/audio/clipAudio";
import type { EditDoc } from "../editor/doc";
import { HookProps } from "../editor/properties/HookProps";
import { LabelProps } from "../editor/properties/LabelProps";
import { ShapeProps } from "../editor/properties/ShapeProps";
import { StickerProps } from "../editor/properties/StickerProps";
import { readInOutAnimation, type Overlay } from "../lib/overlayEdit";
import { openPicker, pickAnimation, renderWithClient, tileNames } from "./animationPickerHelpers";
import { keywordControls } from "./keywordControls";

function makeDoc(hookText: string, animation: { in: string; out: string }): EditDoc {
  return {
    aspect: "9:16",
    pieces: [],
    hook_text: hookText,
    hook_marks: [],
    subtitles: [],
    overlays: [],
    effects: [],
    audio: DEFAULT_AUDIO,
    source_label_on: false,
    source_credit_on: false,
    cover: null,
    bumpers: null,
    layout_segments: [],
    style: { hook: { size: 84, animation } },
  };
}

function makeOverlay(patch: Partial<Overlay>): Overlay {
  return { id: "o1", type: "label", start: 1, end: 4, x: 0.5, y: 0.5, rotation: 0, style: {}, ...patch };
}

beforeEach(() => {
  vi.stubGlobal("fetch", vi.fn(() => Promise.resolve(new Response("[]"))));
});

function setupHook(text = "Rahasia sukses besar hari ini", locked = false) {
  const dispatch = vi.fn();
  renderWithClient(
    <HookProps keywords={keywordControls(dispatch)} titleLanguage="id"
      doc={makeDoc(text, { in: "pop", out: "fade" })}
      hookOptions={[]}
      language="id"
      locked={locked}
      dispatch={dispatch}
      preview={vi.fn()}
      commit={vi.fn()}
    />,
  );
  return dispatch;
}

function setupLabel(overlay: Overlay) {
  const dispatch = vi.fn();
  renderWithClient(
    <LabelProps
      overlay={overlay}
      docStyle={{}}
      language="id"
      duration={10}
      locked={false}
      dispatch={dispatch}
      preview={vi.fn()}
      commit={vi.fn()}
      onSelect={vi.fn()}
    />,
  );
  return dispatch;
}

function setupObject(overlay: Overlay, locked = false) {
  const dispatch = vi.fn();
  const Panel = overlay.type === "sticker" ? StickerProps : ShapeProps;
  renderWithClient(
    <Panel
      overlay={overlay}
      locked={locked}
      dispatch={dispatch}
      preview={vi.fn()}
      commit={vi.fn()}
      onSelect={vi.fn()}
    />,
  );
  return dispatch;
}

describe("hook pickers", () => {
  it("each side dispatches setStyle and keeps the other side", () => {
    const dispatch = setupHook();
    pickAnimation("Animasi masuk hook: Pop", "Naik");
    expect(dispatch).toHaveBeenLastCalledWith({
      type: "setStyle",
      path: ["hook", "animation"],
      value: { in: "rise", out: "fade" },
    });
    pickAnimation("Animasi keluar hook: Pudar", "Zoom");
    expect(dispatch).toHaveBeenLastCalledWith({
      type: "setStyle",
      path: ["hook", "animation"],
      value: { in: "pop", out: "zoom" },
    });
  });

  it("lists the options in table order with the matching description and sample text", () => {
    setupHook();
    const dialog = openPicker("Animasi masuk hook: Pop");
    expect(dialog).toHaveAccessibleName("Animasi masuk hook");
    expect(dialog).toHaveAccessibleDescription("Gerak saat hook mulai tampil.");
    expect(tileNames()).toEqual(IN_TYPE_OPTIONS.map((o) => o.label));
    const tile = screen.getByRole("radio", { name: "Tanpa" });
    expect(within(tile).getByText(/^Rahasia sukses\s+besar$/)).toBeInTheDocument();
  });

  it("out picker lists OUT_TYPE_OPTIONS", () => {
    setupHook("");
    expect(openPicker("Animasi keluar hook: Pudar")).toHaveAccessibleDescription(
      "Gerak saat hook selesai tampil.",
    );
    expect(tileNames()).toEqual(OUT_TYPE_OPTIONS.map((o) => o.label));
    const tile = screen.getByRole("radio", { name: "Tanpa" });
    expect(within(tile).getByText("Contoh hook")).toBeInTheDocument();
  });

  it("is disabled when locked", () => {
    setupHook("Judul", true);
    expect(screen.getByRole("button", { name: "Animasi masuk hook: Pop" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Animasi keluar hook: Pudar" })).toBeDisabled();
  });
});

it("readInOutAnimation treats malformed stored values as none", () => {
  expect(readInOutAnimation({ in: 3, out: "fade" })).toEqual({ in: "none", out: "fade" });
  expect(readInOutAnimation(null)).toEqual({ in: "none", out: "none" });
});

describe("label pickers", () => {
  it("dispatches updateOverlay and keeps the other style keys", () => {
    const style = { size: 72, box: { enabled: true }, animation: { in: "none", out: "drop" } };
    const dispatch = setupLabel(makeOverlay({ text: "Promo", style }));
    pickAnimation("Animasi masuk label: Tanpa", "Pop");
    expect(dispatch).toHaveBeenLastCalledWith({
      type: "updateOverlay",
      id: "o1",
      patch: { style: { ...style, animation: { in: "pop", out: "drop" } } },
    });
  });

  it("falls back to Contoh label for empty text", () => {
    setupLabel(makeOverlay({ text: " " }));
    openPicker("Animasi keluar label: Tanpa");
    const tile = screen.getByRole("radio", { name: "Tanpa" });
    expect(within(tile).getByText("Contoh label")).toBeInTheDocument();
  });
});

describe("sticker and shape pickers", () => {
  const keyframe = (t: number) => ({ t, x: 0.2, y: 0.2, scale: 1, opacity: 1, ease: "linear" });
  const sticker = makeOverlay({
    type: "sticker",
    source: { kind: "emoji", emoji: "😀" },
    style: { size: 200, opacity: 1, keyframes: [keyframe(0), keyframe(1)] },
  });
  const shape = makeOverlay({
    type: "shape",
    style: { shape: "rect", w: 260, h: 160, animation: { in: "typewriter", out: "none" } },
  });

  it("sticker Masuk keeps size and keyframes", () => {
    const dispatch = setupObject(sticker);
    pickAnimation("Masuk: Tanpa", "Pop");
    expect(dispatch).toHaveBeenLastCalledWith({
      type: "updateOverlay",
      id: "o1",
      patch: { style: { ...sticker.style, animation: { in: "pop", out: "none" } } },
    });
  });

  it("dialog names the subject, excludes Ngetik, and hides the drawn sticker from readers", () => {
    setupObject(sticker);
    const dialog = openPicker("Masuk: Tanpa");
    expect(dialog).toHaveAccessibleName("Animasi masuk stiker");
    expect(dialog).toHaveAccessibleDescription("Gerak saat stiker mulai tampil.");
    expect(tileNames()).toEqual(NEW_IN_TYPE_OPTIONS.map((o) => o.label));
    expect(screen.queryByRole("radio", { name: "Ngetik" })).toBeNull();
    expect(within(dialog).queryByRole("group")).toBeNull();
    const drawn = within(dialog).getAllByRole("group", { hidden: true });
    expect(drawn).toHaveLength(NEW_IN_TYPE_OPTIONS.length);
    for (const el of drawn) expect(el.closest("[inert]")).not.toBeNull();
  });

  it("shape Keluar keeps a legacy in value and shows its label", () => {
    const dispatch = setupObject(shape);
    expect(screen.getByRole("button", { name: "Masuk: Ngetik" })).toBeEnabled();
    expect(openPicker("Keluar: Tanpa")).toHaveAccessibleName("Animasi keluar bentuk");
    screen.getByRole("radio", { name: "Pudar" }).click();
    expect(dispatch).toHaveBeenLastCalledWith({
      type: "updateOverlay",
      id: "o1",
      patch: { style: { ...shape.style, animation: { in: "typewriter", out: "fade" } } },
    });
  });

  it.each([sticker, shape])("is disabled when locked", (overlay) => {
    setupObject(overlay, true);
    expect(screen.getByRole("button", { name: /^Masuk: / })).toBeDisabled();
    expect(screen.getByRole("button", { name: /^Keluar: / })).toBeDisabled();
  });
});
