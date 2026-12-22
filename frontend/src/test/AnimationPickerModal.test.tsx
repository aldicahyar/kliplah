import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AnimationPickerButton } from "../editor/picker/AnimationPickerButton";
import { isModalDialogOpen } from "../editor/shortcuts";

const OPTIONS = [
  { value: "none", label: "Tanpa" },
  { value: "pop", label: "Pop" },
  { value: "rise", label: "Naik" },
  { value: "zoom", label: "Zoom" },
  { value: "fade", label: "Pudar" },
];

function setup(props: { value?: string; locked?: boolean } = {}) {
  const onPick = vi.fn();
  const ui = (locked: boolean) => (
    <AnimationPickerButton
      label="Animasi subtitel"
      description="Penjelasan."
      options={OPTIONS}
      value={props.value ?? "pop"}
      locked={locked}
      renderSample={(value, timeS) => `${value}:${String(timeS)}`}
      onPick={onPick}
    />
  );
  const view = render(ui(props.locked ?? false));
  return { onPick, relock: (locked: boolean) => view.rerender(ui(locked)) };
}

const trigger = () => screen.getByRole("button", { name: "Animasi subtitel: Pop" });
const tile = (name: string) => screen.getByRole("radio", { name });

function openPicker(): HTMLElement {
  trigger().focus();
  fireEvent.click(trigger());
  return screen.getByRole("dialog", { name: "Animasi subtitel" });
}

function mockReducedMotion() {
  vi.spyOn(window, "matchMedia").mockImplementation((query: string) => {
    const list: MediaQueryList = Object.assign(new EventTarget(), {
      matches: query.includes("reduce"),
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
    });
    return list;
  });
}

afterEach(() => {
  vi.useRealTimers();
});

describe("AnimationPickerButton", () => {
  it("shows the active label and opens a dialog with one radio per option", () => {
    setup();
    expect(trigger()).toHaveTextContent("PopGanti");
    expect(trigger()).toHaveAttribute("aria-haspopup", "dialog");
    expect(screen.queryByRole("dialog")).toBeNull();
    const dialog = openPicker();
    expect(dialog).toHaveAccessibleDescription("Penjelasan.");
    expect(screen.getByRole("radiogroup", { name: "Animasi subtitel" })).toBeInTheDocument();
    expect(screen.getAllByRole("radio").map((el) => el.textContent?.replace(/^.*?:[\d.]+/, ""))).toEqual(
      OPTIONS.map((o) => o.label),
    );
    expect(screen.getAllByRole("radio", { checked: true })).toEqual([tile("Pop")]);
    expect(tile("Pop")).toHaveFocus();
    expect(isModalDialogOpen()).toBe(true);
  });

  it("picking a tile calls onPick once, closes, and returns focus to the trigger", () => {
    const { onPick } = setup();
    openPicker();
    fireEvent.click(tile("Naik"));
    expect(onPick).toHaveBeenCalledExactlyOnceWith("rise");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(isModalDialogOpen()).toBe(false);
    expect(trigger()).toHaveFocus();
  });

  it("picking the active tile closes without onPick", () => {
    const { onPick } = setup();
    openPicker();
    fireEvent.click(tile("Pop"));
    expect(onPick).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("escape, close button, and backdrop click close without onPick", () => {
    const { onPick } = setup();
    const closers: Array<(dialog: HTMLElement) => void> = [
      (dialog) => fireEvent(dialog, new Event("cancel", { cancelable: true })),
      () => fireEvent.click(screen.getByRole("button", { name: "Tutup (Esc)" })),
      (dialog) => {
        fireEvent.mouseDown(dialog);
        fireEvent.click(dialog);
      },
    ];
    for (const close of closers) {
      close(openPicker());
      expect(screen.queryByRole("dialog")).toBeNull();
    }
    expect(onPick).not.toHaveBeenCalled();
  });

  it("a click inside the panel but between tiles keeps it open", () => {
    setup();
    openPicker();
    fireEvent.click(screen.getByRole("radiogroup"));
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });

  it("a press that starts inside and ends outside keeps it open", () => {
    setup();
    const dialog = openPicker();
    fireEvent.mouseDown(tile("Pop"));
    fireEvent.click(dialog); // browsers send the click to the shared ancestor
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });

  it("can be opened again after the browser closed the dialog on its own", () => {
    const { onPick } = setup();
    const dialog = openPicker();
    dialog.removeAttribute("open");
    fireEvent(dialog, new Event("close"));
    openPicker();
    expect(screen.getAllByRole("radio")).toHaveLength(OPTIONS.length);
    expect(onPick).not.toHaveBeenCalled();
  });

  it("keys pressed in the dialog never reach window shortcuts", () => {
    setup();
    openPicker();
    const onWindowKey = vi.fn();
    window.addEventListener("keydown", onWindowKey);
    for (const key of ["Delete", " ", "Escape"]) fireEvent.keyDown(tile("Pop"), { key });
    window.removeEventListener("keydown", onWindowKey);
    expect(onWindowKey).not.toHaveBeenCalled();
  });

  it("arrow keys, Home, and End move focus with one tab stop", () => {
    setup();
    openPicker();
    const press = (key: string) =>
      fireEvent.keyDown(document.activeElement ?? document.body, { key });
    press("ArrowDown");
    expect(tile("Pudar")).toHaveFocus();
    press("Home");
    expect(tile("Tanpa")).toHaveFocus();
    press("ArrowRight");
    expect(tile("Pop")).toHaveFocus();
    press("End");
    expect(tile("Pudar")).toHaveFocus();
    expect(screen.getAllByRole("radio").filter((el) => el.tabIndex === 0)).toEqual([tile("Pudar")]);
  });

  it("trigger is disabled when locked", () => {
    setup({ locked: true });
    expect(trigger()).toBeDisabled();
  });

  it("closes without picking when locked turns true and stays closed after unlock", () => {
    const { onPick, relock } = setup();
    openPicker();
    relock(true);
    expect(screen.queryByRole("dialog")).toBeNull();
    relock(false);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(onPick).not.toHaveBeenCalled();
  });

  it("reduced motion requests no animation frame and gives samples a null time", () => {
    mockReducedMotion();
    const raf = vi.spyOn(window, "requestAnimationFrame");
    setup();
    openPicker();
    expect(raf).not.toHaveBeenCalled();
    expect(screen.getByText("pop:null")).toBeInTheDocument();
  });

  it("one clock drives the samples and runs only while open", () => {
    vi.useFakeTimers();
    const raf = vi.spyOn(window, "requestAnimationFrame");
    setup();
    act(() => vi.advanceTimersByTime(100));
    expect(raf).not.toHaveBeenCalled();
    openPicker();
    act(() => vi.advanceTimersByTime(500));
    const shown = Number(screen.getByText(/^pop:/).textContent?.split(":")[1]);
    expect(shown).toBeGreaterThan(0.4);
    expect(shown).toBeLessThanOrEqual(0.52);
    fireEvent.click(screen.getByRole("button", { name: "Tutup (Esc)" }));
    raf.mockClear();
    act(() => vi.advanceTimersByTime(200));
    expect(raf).not.toHaveBeenCalled();
  });
});
