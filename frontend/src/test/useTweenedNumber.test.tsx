import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useTweenedNumber } from "../lib/useTweenedNumber";

function TweenProbe({ target }: { target: number | null }) {
  const val = useTweenedNumber(target);
  return <span data-testid="val">{val === null ? "null" : val}</span>;
}

describe("useTweenedNumber", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("naik 10 -> 50 bergerak lewat nilai antara lalu tepat 50 setelah 400 ms", () => {
    let now = 0;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
      return window.setTimeout(() => {
        now += 100;
        cb(now);
      }, 100);
    });
    vi.spyOn(window, "cancelAnimationFrame").mockImplementation((id) => {
      window.clearTimeout(id);
    });

    const { rerender } = render(<TweenProbe target={10} />);
    expect(screen.getByTestId("val")).toHaveTextContent("10");

    rerender(<TweenProbe target={50} />);

    act(() => {
      vi.advanceTimersByTime(100);
    });
    const mid = Number(screen.getByTestId("val").textContent);
    expect(mid).toBeGreaterThan(10);
    expect(mid).toBeLessThan(50);

    act(() => {
      vi.advanceTimersByTime(400);
    });
    expect(screen.getByTestId("val")).toHaveTextContent("50");
  });

  it("turun 100 -> 0 langsung 0", () => {
    const { rerender } = render(<TweenProbe target={100} />);
    expect(screen.getByTestId("val")).toHaveTextContent("100");
    rerender(<TweenProbe target={0} />);
    expect(screen.getByTestId("val")).toHaveTextContent("0");
  });

  it("reduced motion: langsung ke target", () => {
    const orig = window.matchMedia;
    window.matchMedia = vi.fn().mockImplementation((query: string) => ({
      matches: query === "(prefers-reduced-motion: reduce)",
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => true,
    }));
    try {
      const { rerender } = render(<TweenProbe target={10} />);
      rerender(<TweenProbe target={80} />);
      expect(screen.getByTestId("val")).toHaveTextContent("80");
    } finally {
      window.matchMedia = orig;
    }
  });
});
