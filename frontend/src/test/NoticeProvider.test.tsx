import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { StrictMode, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { NoticeApi } from "../components/notice/notice";
import { NoticeProvider, useNotice } from "../components/notice/NoticeProvider";
import { useOwnedNotice } from "../lib/useOwnedNotice";
import { capsule, queryCapsule } from "./noticeHarness";

let api: NoticeApi;

function Probe() {
  api = useNotice();
  return <button type="button">pemicu</button>;
}

function setup() {
  render(
    <StrictMode>
      <NoticeProvider>
        <Probe />
      </NoticeProvider>
    </StrictMode>,
  );
}

const push: NoticeApi["pushNotice"] = (input) => {
  let id = 0;
  act(() => {
    id = api.pushNotice(input);
  });
  return id;
};

const tick = (ms: number) => act(() => void vi.advanceTimersByTime(ms));
const undoAction = (onClick: () => void = () => undefined) => ({ label: "Urungkan", onClick });
const undoButton = () => within(capsule()).getByRole("button", { name: "Urungkan" });

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("components/notice/NoticeProvider", () => {
  it("closes after 4 s without a button", () => {
    setup();
    const onEnd = vi.fn();
    push({ message: "Tersimpan.", onEnd });
    tick(3999);
    expect(within(capsule()).getByText("Tersimpan.")).toBeInTheDocument();
    tick(1);
    expect(queryCapsule()).toBeNull();
    expect(onEnd.mock.calls).toEqual([["timeout"]]);
  });

  it("keeps a notice with a button for 6 s", () => {
    setup();
    push({ message: "Ditolak.", action: undoAction() });
    tick(5999);
    expect(queryCapsule()).not.toBeNull();
    tick(1);
    expect(queryCapsule()).toBeNull();
  });

  it("pauses while hovered and resumes with the remaining time", () => {
    setup();
    push({ message: "Ditolak.", action: undoAction() });
    tick(5000);
    fireEvent.mouseEnter(capsule());
    tick(60000);
    expect(queryCapsule()).not.toBeNull();
    fireEvent.mouseLeave(capsule());
    tick(999);
    expect(queryCapsule()).not.toBeNull();
    tick(1);
    expect(queryCapsule()).toBeNull();
  });

  it("pauses while focus is inside", () => {
    setup();
    push({ message: "Ditolak.", action: undoAction() });
    tick(5000);
    act(() => undoButton().focus());
    tick(60000);
    expect(queryCapsule()).not.toBeNull();
    act(() => undoButton().blur());
    tick(999);
    expect(queryCapsule()).not.toBeNull();
    tick(1);
    expect(queryCapsule()).toBeNull();
  });

  it("a new notice replaces the old one", () => {
    setup();
    const onEnd = vi.fn();
    push({ message: "Satu.", onEnd });
    let endedBeforeReturn = false;
    act(() => {
      api.pushNotice({ message: "Dua." });
      endedBeforeReturn = onEnd.mock.calls.length === 1;
    });
    expect(endedBeforeReturn).toBe(true);
    expect(onEnd.mock.calls).toEqual([["replaced"]]);
    expect(screen.getAllByRole("group", { name: "Notifikasi" })).toHaveLength(1);
    expect(within(capsule()).getByText("Dua.")).toBeInTheDocument();
  });

  it("dismiss ends only the active notice", () => {
    setup();
    const first = vi.fn();
    const second = vi.fn();
    const oldId = push({ message: "Satu.", onEnd: first });
    const newId = push({ message: "Dua.", onEnd: second });
    act(() => api.dismissNotice(oldId));
    expect(queryCapsule()).not.toBeNull();
    act(() => api.dismissNotice(newId));
    expect(queryCapsule()).toBeNull();
    expect(second.mock.calls).toEqual([["dismissed"]]);
    expect(first).toHaveBeenCalledTimes(1);
  });

  it("runs onEnd before onClick and only once on a double click", () => {
    setup();
    const events: string[] = [];
    push({
      message: "Ditolak.",
      action: undoAction(() => events.push("click")),
      onEnd: (reason) => events.push(`end:${reason}`),
    });
    const button = undoButton();
    fireEvent.click(button);
    fireEvent.click(button);
    expect(events).toEqual(["end:action", "click"]);
    expect(queryCapsule()).toBeNull();
  });

  it("onEnd may push a new notice", () => {
    setup();
    const followUpEnd = vi.fn();
    const onEnd = vi.fn(() => void api.pushNotice({ message: "Susulan.", onEnd: followUpEnd }));
    push({ message: "Satu.", onEnd });
    tick(4000);
    expect(within(capsule()).getByText("Susulan.")).toBeInTheDocument();
    expect(onEnd).toHaveBeenCalledTimes(1);
    tick(4000);
    expect(followUpEnd.mock.calls).toEqual([["timeout"]]);
  });

  it("keeps counting after the focused button disappears", () => {
    setup();
    push({ message: "Ditolak.", action: undoAction() });
    act(() => undoButton().focus());
    push({ message: "Tersimpan." });
    tick(4000);
    expect(queryCapsule()).toBeNull();

    push({
      message: "Ditolak.",
      action: undoAction(() => void api.pushNotice({ message: "Dibatalkan." })),
    });
    act(() => undoButton().focus());
    fireEvent.click(undoButton());
    expect(within(capsule()).getByText("Dibatalkan.")).toBeInTheDocument();
    tick(4000);
    expect(queryCapsule()).toBeNull();
  });

  it("the same message twice is announced again", () => {
    setup();
    const announced = () => document.querySelector("[aria-live] span");
    push({ message: "Sama." });
    const first = announced();
    push({ message: "Sama." });
    expect(announced()).toHaveTextContent("Sama.");
    expect(announced()).not.toBe(first);
  });

  it("the same message twice restarts the time", () => {
    setup();
    push({ message: "Tersimpan." });
    tick(3000);
    push({ message: "Tersimpan." });
    tick(3000);
    expect(queryCapsule()).not.toBeNull();
  });

  it("announces politely and does not move focus", () => {
    setup();
    act(() => screen.getByRole("button", { name: "pemicu" }).focus());
    push({ message: "Ditolak.", action: undoAction() });
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "pemicu" }));
    expect(document.querySelector('[aria-live="polite"]')).toHaveTextContent("Ditolak.");
  });

  it("does nothing without a provider", () => {
    render(<Probe />);
    expect(push({ message: "Tersimpan." })).toBe(0);
    expect(queryCapsule()).toBeNull();
  });
});

describe("lib/useOwnedNotice", () => {
  let owned: NoticeApi;

  function Owner({ scope }: { scope: string }) {
    owned = useOwnedNotice(scope);
    return null;
  }

  function Host() {
    const [state, setState] = useState<{ open: boolean; scope: string }>({ open: true, scope: "a" });
    return (
      <NoticeProvider>
        <button type="button" onClick={() => setState({ open: true, scope: "b" })}>
          ganti
        </button>
        <button type="button" onClick={() => setState({ open: false, scope: "b" })}>
          tutup
        </button>
        {state.open ? <Owner scope={state.scope} /> : null}
      </NoticeProvider>
    );
  }

  const pushOwned: NoticeApi["pushNotice"] = (input) => {
    let id = 0;
    act(() => {
      id = owned.pushNotice(input);
    });
    return id;
  };

  it("dismisses its action notice on scope change and on unmount", () => {
    render(<Host />);
    const onScope = vi.fn();
    pushOwned({ message: "Ditolak.", action: undoAction(), onEnd: onScope });
    fireEvent.click(screen.getByRole("button", { name: "ganti" }));
    expect(onScope.mock.calls).toEqual([["dismissed"]]);

    const onClose = vi.fn();
    pushOwned({ message: "Ditolak.", action: undoAction(), onEnd: onClose });
    fireEvent.click(screen.getByRole("button", { name: "tutup" }));
    expect(onClose.mock.calls).toEqual([["dismissed"]]);
    expect(queryCapsule()).toBeNull();
  });

  it("keeps a notice without a button when its page goes away", () => {
    render(<Host />);
    pushOwned({ message: "Tersimpan." });
    fireEvent.click(screen.getByRole("button", { name: "tutup" }));
    expect(within(capsule()).getByText("Tersimpan.")).toBeInTheDocument();
  });
});
