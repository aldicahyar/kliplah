import { describe, expect, it } from "vitest";
import {
  EDITOR_SHORTCUT_GROUPS,
  editorKeyAction,
  isTypingTarget,
} from "../editor/shortcuts";

function keyEvent(
  key: string,
  opts: { shiftKey?: boolean; ctrlKey?: boolean; metaKey?: boolean; altKey?: boolean; target?: EventTarget | null } = {},
): KeyboardEvent {
  return {
    key,
    code: key === " " ? "Space" : key,
    shiftKey: Boolean(opts.shiftKey),
    ctrlKey: Boolean(opts.ctrlKey),
    metaKey: Boolean(opts.metaKey),
    altKey: Boolean(opts.altKey),
    target: opts.target ?? null,
  } as unknown as KeyboardEvent;
}

describe("editor/shortcuts", () => {
  it("detects typing targets (input, textarea, select, contenteditable)", () => {
    const input = document.createElement("input");
    const textarea = document.createElement("textarea");
    const select = document.createElement("select");
    const editable = document.createElement("div");
    editable.contentEditable = "true";
    const button = document.createElement("button");

    expect(isTypingTarget(input)).toBe(true);
    expect(isTypingTarget(textarea)).toBe(true);
    expect(isTypingTarget(select)).toBe(true);
    expect(isTypingTarget(editable)).toBe(true);
    expect(isTypingTarget(button)).toBe(false);
    expect(isTypingTarget(null)).toBe(false);
  });

  it("maps basic V13a shortcuts and ignores them when typing", () => {
    expect(EDITOR_SHORTCUT_GROUPS.length).toBeGreaterThan(0);

    expect(editorKeyAction(keyEvent(" "))).toBe("toggle");
    expect(editorKeyAction(keyEvent("ArrowLeft"))).toBe("frameBack");
    expect(editorKeyAction(keyEvent("ArrowRight"))).toBe("frameFwd");
    expect(editorKeyAction(keyEvent("ArrowLeft", { shiftKey: true }))).toBe("secBack");
    expect(editorKeyAction(keyEvent("ArrowRight", { shiftKey: true }))).toBe("secFwd");
    expect(editorKeyAction(keyEvent("Home"))).toBe("home");
    expect(editorKeyAction(keyEvent("End"))).toBe("end");
    expect(editorKeyAction(keyEvent("Delete"))).toBe("delete");
    expect(editorKeyAction(keyEvent("Backspace"))).toBe("delete");
    expect(editorKeyAction(keyEvent("z", { ctrlKey: true }))).toBe("undo");
    expect(editorKeyAction(keyEvent("z", { ctrlKey: true, shiftKey: true }))).toBe("redo");
    expect(editorKeyAction(keyEvent("y", { ctrlKey: true }))).toBe("redo");
    expect(editorKeyAction(keyEvent("Escape"))).toBe("escape");

    const input = document.createElement("input");
    expect(editorKeyAction(keyEvent(" ", { target: input }))).toBeNull();
    expect(editorKeyAction(keyEvent("Delete", { target: input }))).toBeNull();
    expect(editorKeyAction(keyEvent("z", { ctrlKey: true, target: input }))).toBeNull();

    const button = document.createElement("button");
    expect(editorKeyAction(keyEvent(" ", { target: button }))).toBeNull();
  });

  it("maps V13b shortcuts (S/Ctrl+B, Q/W, Ctrl+D, N, Ctrl+=/Ctrl+-), supports Caps Lock, and ignores Shift/Alt/typing", () => {
    expect(editorKeyAction(keyEvent("s"))).toBe("split");
    expect(editorKeyAction(keyEvent("S"))).toBe("split");
    expect(editorKeyAction(keyEvent("b", { ctrlKey: true }))).toBe("split");
    expect(editorKeyAction(keyEvent("q"))).toBe("trimStart");
    expect(editorKeyAction(keyEvent("w"))).toBe("trimEnd");
    expect(editorKeyAction(keyEvent("d", { ctrlKey: true }))).toBe("duplicate");
    expect(editorKeyAction(keyEvent("n"))).toBe("magnet");
    expect(editorKeyAction(keyEvent("=", { ctrlKey: true }))).toBe("zoomIn");
    expect(editorKeyAction(keyEvent("+", { ctrlKey: true }))).toBe("zoomIn");
    expect(editorKeyAction(keyEvent("-", { ctrlKey: true }))).toBe("zoomOut");

    // Shift+S, Alt+S ignored
    expect(editorKeyAction(keyEvent("S", { shiftKey: true }))).toBeNull();
    expect(editorKeyAction(keyEvent("s", { altKey: true }))).toBeNull();

    // Typing target ignored
    const input = document.createElement("input");
    expect(editorKeyAction(keyEvent("s", { target: input }))).toBeNull();
    expect(editorKeyAction(keyEvent("d", { ctrlKey: true, target: input }))).toBeNull();
    expect(editorKeyAction(keyEvent("=", { ctrlKey: true, target: input }))).toBeNull();

    const editable = document.createElement("div");
    editable.contentEditable = "true";
    expect(editorKeyAction(keyEvent("q", { target: editable }))).toBeNull();
  });

  it("maps V13c J/K/L shortcuts without modifiers and ignores when typing or with modifiers", () => {
    expect(editorKeyAction(keyEvent("j"))).toBe("secBack");
    expect(editorKeyAction(keyEvent("J"))).toBe("secBack");
    expect(editorKeyAction(keyEvent("k"))).toBe("pause");
    expect(editorKeyAction(keyEvent("K"))).toBe("pause");
    expect(editorKeyAction(keyEvent("l"))).toBe("secFwd");
    expect(editorKeyAction(keyEvent("L"))).toBe("secFwd");

    expect(editorKeyAction(keyEvent("j", { ctrlKey: true }))).toBeNull();
    expect(editorKeyAction(keyEvent("k", { altKey: true }))).toBeNull();
    expect(editorKeyAction(keyEvent("l", { shiftKey: true }))).toBeNull();

    const textarea = document.createElement("textarea");
    expect(editorKeyAction(keyEvent("j", { target: textarea }))).toBeNull();
    expect(editorKeyAction(keyEvent("k", { target: textarea }))).toBeNull();
    expect(editorKeyAction(keyEvent("l", { target: textarea }))).toBeNull();
  });
});
