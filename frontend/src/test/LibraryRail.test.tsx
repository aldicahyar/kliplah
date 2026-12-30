import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { EDITOR_CATEGORIES } from "../editor/library/EditorLibrary";
import { LibraryRail } from "../editor/library/LibraryRail";

function setScrollMetrics(
  el: HTMLElement,
  metrics: { scrollHeight: number; clientHeight: number; scrollTop: number },
) {
  Object.defineProperty(el, "scrollHeight", { configurable: true, value: metrics.scrollHeight });
  Object.defineProperty(el, "clientHeight", { configurable: true, value: metrics.clientHeight });
  Object.defineProperty(el, "scrollTop", {
    configurable: true,
    writable: true,
    value: metrics.scrollTop,
  });
}

describe("LibraryRail", () => {
  const originalResizeObserver = globalThis.ResizeObserver;

  afterEach(() => {
    globalThis.ResizeObserver = originalResizeObserver;
  });

  it("renders all 12 categories including Sumber, Sampul and Bumper, marks active, and calls onSelect", () => {
    const onSelect = vi.fn();
    render(
      <LibraryRail
        categories={EDITOR_CATEGORIES}
        activeCategory="gaya"
        onSelect={onSelect}
      />,
    );

    const buttons = screen.getAllByRole("button");
    expect(buttons.map((b) => b.textContent)).toEqual([
      "Teks",
      "Stiker",
      "Audio",
      "Efek",
      "Subtitel",
      "Logo",
      "Sumber",
      "Sampul",
      "Bumper",
      "Bingkai",
      "Filter",
      "Gaya",
    ]);
    expect(screen.getByRole("button", { name: "Gaya" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "Filter" })).toHaveAttribute("aria-pressed", "false");

    fireEvent.click(screen.getByRole("button", { name: "Sumber" }));
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onSelect).toHaveBeenCalledWith("sumber");
  });

  it("toggles bottom fade on overflow and scroll without ResizeObserver", () => {
    vi.stubGlobal("ResizeObserver", undefined);
    const { container } = render(
      <LibraryRail
        categories={EDITOR_CATEGORIES}
        activeCategory="teks"
        onSelect={vi.fn()}
      />,
    );

    const nav = screen.getByRole("navigation", { name: "Kategori pustaka" });
    const fade = container.querySelector(".editor-library-rail-fade");
    expect(fade).not.toBeNull();
    expect(fade).not.toHaveClass("is-visible");

    setScrollMetrics(nav, { scrollHeight: 400, clientHeight: 260, scrollTop: 0 });
    fireEvent.scroll(nav);
    expect(fade).toHaveClass("is-visible");

    setScrollMetrics(nav, { scrollHeight: 400, clientHeight: 260, scrollTop: 138 });
    fireEvent.scroll(nav);
    expect(fade).not.toHaveClass("is-visible");

    setScrollMetrics(nav, { scrollHeight: 400, clientHeight: 260, scrollTop: 40 });
    fireEvent.scroll(nav);
    expect(fade).toHaveClass("is-visible");
  });

  it("hides bottom fade on resize when all categories fit", () => {
    const { container } = render(
      <LibraryRail
        categories={EDITOR_CATEGORIES}
        activeCategory="teks"
        onSelect={vi.fn()}
      />,
    );

    const nav = screen.getByRole("navigation", { name: "Kategori pustaka" });
    const fade = container.querySelector(".editor-library-rail-fade");
    setScrollMetrics(nav, { scrollHeight: 400, clientHeight: 260, scrollTop: 0 });
    fireEvent.scroll(nav);
    expect(fade).toHaveClass("is-visible");

    setScrollMetrics(nav, { scrollHeight: 260, clientHeight: 260, scrollTop: 0 });
    fireEvent(window, new Event("resize"));
    expect(fade).not.toHaveClass("is-visible");
  });

  it("updates bottom fade via ResizeObserver, activeCategory change, and disconnects on unmount", () => {
    const observers: Array<{ cb: ResizeObserverCallback; inst: FakeResizeObserver }> = [];
    class FakeResizeObserver {
      disconnect = vi.fn();
      constructor(cb: ResizeObserverCallback) {
        observers.push({ cb, inst: this });
      }
      observe() {}
      unobserve() {}
    }
    vi.stubGlobal("ResizeObserver", FakeResizeObserver);

    const { container, rerender, unmount } = render(
      <LibraryRail
        categories={EDITOR_CATEGORIES}
        activeCategory="teks"
        onSelect={vi.fn()}
      />,
    );

    const nav = screen.getByRole("navigation", { name: "Kategori pustaka" });
    const fade = container.querySelector(".editor-library-rail-fade");
    const first = observers[0];
    expect(first).toBeDefined();

    setScrollMetrics(nav, { scrollHeight: 400, clientHeight: 240, scrollTop: 0 });
    act(() => {
      first.cb([], first.inst);
    });
    expect(fade).toHaveClass("is-visible");

    setScrollMetrics(nav, { scrollHeight: 240, clientHeight: 240, scrollTop: 0 });
    rerender(
      <LibraryRail
        categories={EDITOR_CATEGORIES}
        activeCategory="subtitel"
        onSelect={vi.fn()}
      />,
    );
    expect(fade).not.toHaveClass("is-visible");

    const latest = observers[observers.length - 1];
    expect(first.inst.disconnect).toHaveBeenCalledTimes(1);
    setScrollMetrics(nav, { scrollHeight: 400, clientHeight: 240, scrollTop: 0 });
    act(() => {
      latest.cb([], latest.inst);
    });
    expect(fade).toHaveClass("is-visible");

    setScrollMetrics(nav, { scrollHeight: 400, clientHeight: 420, scrollTop: 0 });
    act(() => {
      latest.cb([], latest.inst);
    });
    expect(fade).not.toHaveClass("is-visible");

    unmount();
    expect(latest.inst.disconnect).toHaveBeenCalledTimes(1);
  });
});
