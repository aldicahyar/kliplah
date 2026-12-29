import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HOLD_MS, HoldButton } from "../components/HoldButton";
import { VersionDeleteButton } from "../components/clipGroup/VersionDeleteButton";
import { VersionDeleteProvider } from "../components/clipGroup/VersionDeleteProvider";
import { NoticeProvider } from "../components/notice/NoticeProvider";
import { capsule } from "./noticeHarness";
import { createTestQueryClient, makeGroupMembers, makeVersionClip } from "./versionHarness";
import { QueryClientProvider } from "@tanstack/react-query";

const pointerDown = (el: HTMLElement, button = 0) =>
  fireEvent(el, new MouseEvent("pointerdown", { button, bubbles: true, cancelable: true }));
const pointerUp = (el: HTMLElement, button = 0) =>
  fireEvent(el, new MouseEvent("pointerup", { button, bubbles: true, cancelable: true }));

describe("components/HoldButton", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it.each([
    {
      name: "pointer",
      down: (el: HTMLElement) => pointerDown(el, 0),
      up: (el: HTMLElement) => pointerUp(el, 0),
    },
    {
      name: "Enter",
      down: (el: HTMLElement) => fireEvent.keyDown(el, { key: "Enter" }),
      up: (el: HTMLElement) => fireEvent.keyUp(el, { key: "Enter" }),
    },
    {
      name: "Space",
      down: (el: HTMLElement) => fireEvent.keyDown(el, { key: " " }),
      up: (el: HTMLElement) => fireEvent.keyUp(el, { key: " " }),
    },
  ])("$name: release at 799 ms calls onShort; holding 800 ms calls onHold once", ({ down, up }) => {
    const onHold = vi.fn();
    const onShort = vi.fn();
    render(
      <HoldButton label="Hapus" ariaLabel="Hapus versi" onHold={onHold} onShort={onShort} />,
    );
    const btn = screen.getByRole("button", { name: "Hapus versi" });

    down(btn);
    act(() => {
      vi.advanceTimersByTime(HOLD_MS - 1);
    });
    up(btn);
    expect(onShort).toHaveBeenCalledTimes(1);
    expect(onHold).not.toHaveBeenCalled();

    onShort.mockClear();
    down(btn);
    act(() => {
      vi.advanceTimersByTime(HOLD_MS);
    });
    expect(onHold).toHaveBeenCalledTimes(1);
    up(btn);
    expect(onShort).not.toHaveBeenCalled();
  });

  it("cancels on pointerleave, pointercancel, and blur without calling onHold or onShort", () => {
    const onHold = vi.fn();
    const onShort = vi.fn();
    render(<HoldButton label="Hapus" ariaLabel="Hapus versi" onHold={onHold} onShort={onShort} />);
    const btn = screen.getByRole("button", { name: "Hapus versi" });

    for (const cancel of [
      () => fireEvent.pointerLeave(btn),
      () => fireEvent.pointerCancel(btn),
      () => fireEvent.blur(btn),
    ]) {
      pointerDown(btn, 0);
      act(() => {
        vi.advanceTimersByTime(400);
      });
      cancel();
      act(() => {
        vi.advanceTimersByTime(HOLD_MS);
      });
    }
    expect(onHold).not.toHaveBeenCalled();
    expect(onShort).not.toHaveBeenCalled();
  });

  it("ignores repeated keydown, secondary mouse buttons, and unmount mid-hold", () => {
    const onHold = vi.fn();
    const onShort = vi.fn();
    const { unmount } = render(
      <HoldButton label="Hapus" ariaLabel="Hapus versi" onHold={onHold} onShort={onShort} />,
    );
    const btn = screen.getByRole("button", { name: "Hapus versi" });

    pointerDown(btn, 2);
    act(() => {
      vi.advanceTimersByTime(HOLD_MS);
    });
    expect(onHold).not.toHaveBeenCalled();

    fireEvent.keyDown(btn, { key: "Enter" });
    act(() => {
      vi.advanceTimersByTime(500);
    });
    fireEvent.keyDown(btn, { key: "Enter", repeat: true });
    act(() => {
      vi.advanceTimersByTime(300);
    });
    expect(onHold).toHaveBeenCalledTimes(1);
    fireEvent.keyUp(btn, { key: "Enter" });

    onHold.mockClear();
    pointerDown(btn, 0);
    act(() => {
      vi.advanceTimersByTime(400);
    });
    unmount();
    act(() => {
      vi.advanceTimersByTime(HOLD_MS);
    });
    expect(onHold).not.toHaveBeenCalled();
    expect(onShort).not.toHaveBeenCalled();
  });

  it("keeps a key that is still held after the action away from the page until it is released", () => {
    const pageKeys = vi.fn();
    window.addEventListener("keydown", pageKeys);
    const onHold = vi.fn();
    const { unmount } = render(
      <HoldButton label="Hapus" ariaLabel="Hapus versi" onHold={onHold} onShort={vi.fn()} />,
    );
    fireEvent.keyDown(screen.getByRole("button", { name: "Hapus versi" }), { key: " " });
    act(() => {
      vi.advanceTimersByTime(HOLD_MS);
    });
    expect(onHold).toHaveBeenCalledTimes(1);
    unmount();

    // fireEvent returns false when preventDefault was called, which also stops page scrolling.
    expect(fireEvent.keyDown(document.body, { key: " ", repeat: true })).toBe(false);
    expect(pageKeys).not.toHaveBeenCalled();

    fireEvent.keyUp(document.body, { key: " " });
    fireEvent.keyDown(document.body, { key: " ", repeat: true });
    expect(pageKeys).toHaveBeenCalledTimes(1);
    window.removeEventListener("keydown", pageKeys);
  });

  it("calls onShort on click without prior press and stops propagation to parent", () => {
    const onHold = vi.fn();
    const onShort = vi.fn();
    const parentClick = vi.fn();
    render(
      <div onClick={parentClick}>
        <HoldButton label="Hapus" ariaLabel="Hapus versi" onHold={onHold} onShort={onShort} />
      </div>,
    );
    const btn = screen.getByRole("button", { name: "Hapus versi" });
    fireEvent.click(btn);
    expect(onShort).toHaveBeenCalledTimes(1);
    expect(parentClick).not.toHaveBeenCalled();

    onShort.mockClear();
    pointerDown(btn, 0);
    pointerUp(btn, 0);
    fireEvent.click(btn);
    expect(onShort).toHaveBeenCalledTimes(1);
    expect(parentClick).not.toHaveBeenCalled();
  });

  it("VersionDeleteButton uses accessible name, hints in capsule on short press, and disables while busy", async () => {
    let finishCancel: (r: Response) => void = () => undefined;
    vi.stubGlobal(
      "fetch",
      vi.fn(() => new Promise<Response>((resolve) => (finishCancel = resolve))),
    );
    const members = makeGroupMembers([
      { id: "p", aspect: "9:16" },
      { id: "v", aspect: "16:9" },
    ]);
    const version = makeVersionClip("v", "p", members, { aspect: "16:9" });
    const qc = createTestQueryClient();

    render(
      <QueryClientProvider client={qc}>
        <NoticeProvider>
          <VersionDeleteProvider>
            <VersionDeleteButton clip={version} />
          </VersionDeleteProvider>
        </NoticeProvider>
      </QueryClientProvider>,
    );

    const btn = screen.getByRole("button", { name: "Hapus versi 16:9, tahan sampai terisi penuh" });
    fireEvent.click(btn);
    expect(capsule()).toHaveTextContent("Tahan sampai terisi penuh");

    pointerDown(btn, 0);
    await act(async () => {
      vi.advanceTimersByTime(HOLD_MS);
    });
    expect(btn).toBeDisabled();
    await act(async () => {
      finishCancel(
        new Response(JSON.stringify({ cancelled: false }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      );
    });
  });
});
