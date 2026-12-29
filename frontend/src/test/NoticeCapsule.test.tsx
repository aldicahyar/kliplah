import { act, fireEvent, render, within } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NOTICE_MS, type NoticeApi, type NoticeInput } from "../components/notice/notice";
import { NoticeProvider, useNotice } from "../components/notice/NoticeProvider";
import { capsule, queryCapsule } from "./noticeHarness";

let api: NoticeApi;

function Probe() {
  api = useNotice();
  return null;
}

const setup = () =>
  render(
    <NoticeProvider>
      <Probe />
    </NoticeProvider>,
  );

const push = (input: NoticeInput) => {
  let id = 0;
  act(() => {
    id = api.pushNotice(input);
  });
  return id;
};

interface FakeAnimation {
  onfinish: (() => void) | null;
  cancel: () => void;
}

const calls: string[] = [];
const animations: FakeAnimation[] = [];
const prototype = HTMLElement.prototype as unknown as Record<string, unknown>;

function fakePopover() {
  prototype.showPopover = vi.fn(() => calls.push("show"));
  prototype.hidePopover = vi.fn(() => calls.push("hide"));
}

function fakeAnimate() {
  const animate = vi.fn(() => {
    const animation: FakeAnimation = { onfinish: null, cancel: vi.fn() };
    animations.push(animation);
    return animation;
  });
  prototype.animate = animate;
  return animate;
}

function fakeReducedMotion() {
  vi.stubGlobal(
    "matchMedia",
    vi.fn((query: string) => ({ matches: query.includes("reduce") })),
  );
}

beforeEach(() => {
  calls.length = 0;
  animations.length = 0;
});

afterEach(() => {
  delete prototype.showPopover;
  delete prototype.hidePopover;
  delete prototype.animate;
  vi.unstubAllGlobals();
});

describe("components/notice/NoticeCapsule", () => {
  it("re-enters the top layer for every new notice", () => {
    fakePopover();
    const { container } = setup();
    expect(container.querySelector(".notice-layer")).toHaveAttribute("popover", "manual");
    expect(calls).toEqual([]);
    push({ message: "Satu." });
    push({ message: "Dua." });
    expect(calls).toEqual(["show", "hide", "show"]);
  });

  it("leaves the top layer once the notice is gone", () => {
    fakePopover();
    setup();
    const id = push({ message: "Satu." });
    act(() => api.dismissNotice(id));
    expect(calls).toEqual(["show", "hide"]);
  });

  it("works without popover or animation support", () => {
    setup();
    const id = push({ message: "Satu." });
    expect(capsule()).toHaveTextContent("Satu.");
    act(() => api.dismissNotice(id));
    expect(queryCapsule()).toBeNull();
  });

  it("stays on screen while closing, with its button disabled and onEnd already run", () => {
    fakeAnimate();
    setup();
    const onEnd = vi.fn();
    const onClick = vi.fn();
    const id = push({ message: "Ditolak.", action: { label: "Urungkan", onClick }, onEnd });
    act(() => api.dismissNotice(id));
    expect(onEnd).toHaveBeenCalledTimes(1);
    const button = within(capsule()).getByRole("button", { name: "Urungkan" });
    expect(button).toBeDisabled();
    fireEvent.click(button);
    expect(onClick).not.toHaveBeenCalled();
    act(() => animations.at(-1)?.onfinish?.());
    expect(queryCapsule()).toBeNull();
  });

  it("a hover during closing does not freeze the next notice", () => {
    vi.useFakeTimers();
    try {
      fakeAnimate();
      setup();
      const id = push({ message: "Satu." });
      act(() => api.dismissNotice(id));
      fireEvent.mouseEnter(capsule());
      act(() => animations.at(-1)?.onfinish?.());
      const onEnd = vi.fn();
      push({ message: "Dua.", onEnd });
      act(() => {
        vi.advanceTimersByTime(NOTICE_MS);
      });
      expect(onEnd).toHaveBeenCalledWith("timeout");
    } finally {
      vi.useRealTimers();
    }
  });

  it("measures the new width only after cancelling the morph still running", () => {
    const animate = fakeAnimate();
    const running = () => animations.some((a) => vi.mocked(a.cancel).mock.calls.length === 0);
    const width = vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockImplementation(() => (running() ? 70 : 300));
    try {
      setup();
      push({ message: "Satu." });
      push({ message: "Dua." });
      expect(animate.mock.calls.at(-1)).toEqual([[{ width: "70px" }, { width: "300px" }], expect.anything()]);
    } finally {
      width.mockRestore();
    }
  });

  it("sits below the editor top bar so its buttons stay reachable", () => {
    const css = readFileSync(resolve(process.cwd(), "src/styles/notice.css"), "utf-8");
    expect(css).toMatch(/html:has\(\.editor-root\) \.notice-layer \{\s*top: 64px;/);
  });

  it("opens the shape first, then fades the text in", () => {
    const animate = fakeAnimate();
    setup();
    push({ message: "Satu." });
    expect(animate.mock.contexts).toEqual([capsule().firstElementChild, capsule()]);
    expect(animate.mock.calls).toEqual([
      [[{ opacity: 0 }, { opacity: 1 }], { duration: 180, delay: 320, fill: "backwards" }],
      [expect.anything(), { duration: 420, easing: "cubic-bezier(0.4, 0, 0.2, 1)" }],
    ]);
  });

  it("fades the text out before the shape closes", () => {
    const animate = fakeAnimate();
    setup();
    const id = push({ message: "Satu." });
    animate.mockClear();
    act(() => api.dismissNotice(id));
    expect(animate.mock.contexts).toEqual([capsule().firstElementChild, capsule()]);
    expect(animate.mock.calls).toEqual([
      [[{ opacity: 1 }, { opacity: 0 }], { duration: 180, fill: "forwards" }],
      [
        expect.anything(),
        { duration: 320, delay: 180, easing: "cubic-bezier(0.4, 0, 0.2, 1)", fill: "forwards" },
      ],
    ]);
  });

  it("removes at once when motion is reduced", () => {
    const animate = fakeAnimate();
    fakeReducedMotion();
    setup();
    const id = push({ message: "Satu." });
    act(() => api.dismissNotice(id));
    expect(animate).not.toHaveBeenCalled();
    expect(queryCapsule()).toBeNull();
  });

  it("marks the icon by kind and hides it from screen readers", () => {
    const { container } = setup();
    push({ message: "Satu." });
    expect(container.querySelector("svg.notice-icon")).toHaveAttribute("data-icon", "done");
    expect(container.querySelector("svg.notice-icon")).toHaveAttribute("aria-hidden", "true");
    push({ message: "Dua.", icon: "info" });
    expect(container.querySelector("svg.notice-icon")).toHaveAttribute("data-icon", "info");
  });

  it("is styled with tokens that exist, as a rounded layer over everything", () => {
    const tokens = readFileSync(resolve(process.cwd(), "src/styles/tokens.css"), "utf-8");
    const css = readFileSync(resolve(process.cwd(), "src/styles/notice.css"), "utf-8");
    const defined = new Set([...tokens.matchAll(/(--[\w-]+)\s*:/g)].map((match) => match[1]));
    for (const match of css.matchAll(/var\((--[\w-]+)/g)) {
      expect(defined.has(match[1]), `notice.css memakai ${match[1]}`).toBe(true);
    }
    expect(css).toContain("border-radius: 999px");
    expect(css).toContain("html.theme-dark .notice-capsule");
  });
});
