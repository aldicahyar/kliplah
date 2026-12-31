import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_AUDIO } from "../editor/audio/clipAudio";
import type { DocContext, EditDoc } from "../editor/doc";
import { EditorTimeline } from "../editor/timeline/EditorTimeline";
import type { TimelineView } from "../editor/timelineMath";

// Vitest strips CSS imports (even ?raw), so the stylesheet is read from disk like AppShell.test.tsx does.
const globalCss = readFileSync(resolve(process.cwd(), "src/styles/global.css"), "utf-8").replace(/\r\n/g, "\n");

const SCROLL_CLIENT_WIDTH_PX = 500;
const SCROLL_CLIENT_HEIGHT_PX = 120;

function makeDoc(): EditDoc {
  return {
    aspect: "9:16",
    pieces: [{ project_id: "p1", start: 0, end: 60 }],
    hook_text: "Judul hook",
    hook_marks: [],
    subtitles: [{ id: 1, start: 0.5, end: 3.0, text: "Baris satu" }],
    overlays: [
      { id: "lbl-1", type: "label", start: 1, end: 6, x: 0.5, y: 0.3, rotation: 0, text: "A", style: {} },
      { id: "lbl-2", type: "label", start: 2, end: 7, x: 0.5, y: 0.6, rotation: 0, text: "B", style: {} },
    ],
    effects: [],
    audio: DEFAULT_AUDIO,
    source_label_on: false,
    source_credit_on: false,
    cover: null,
    bumpers: null,
    layout_segments: [
      { start: 0, end: 60, layout: "fit_blur", params: { y: 0, scale: 1 }, piece_index: 0, user_override: true },
    ],
    style: { hook: { enabled: true, duration: 3 } },
  };
}

const ctx: DocContext = {
  duration: 60,
  language: "id",
  boundaries: [],
  hasFacecam: false,
  autoLayout: null,
};

const view: TimelineView = { pxPerSec: 40, scrollLeft: 0, width: SCROLL_CLIENT_WIDTH_PX };

interface RenderOptions {
  playerTime?: number;
  playing?: boolean;
  onView?: (next: TimelineView) => void;
  doc?: EditDoc;
}

function timeline({ playerTime = 0, playing = false, onView = vi.fn(), doc = makeDoc() }: RenderOptions = {}) {
  return (
    <EditorTimeline
      doc={doc}
      ctx={ctx}
      view={view}
      onView={onView}
      playerTime={playerTime}
      playing={playing}
      seek={vi.fn()}
      selection={null}
      onSelect={vi.fn()}
      mode="lengkap"
      onMode={vi.fn()}
    />
  );
}

function getScrollEl(): HTMLElement {
  const el = document.querySelector<HTMLElement>(".editor-timeline-scroll");
  if (!el) throw new Error("scroll container missing");
  Object.defineProperty(el, "clientWidth", { configurable: true, value: SCROLL_CLIENT_WIDTH_PX });
  Object.defineProperty(el, "clientHeight", { configurable: true, value: SCROLL_CLIENT_HEIGHT_PX });
  return el;
}

function wheel(el: HTMLElement, init: WheelEventInit): WheelEvent {
  const event = new WheelEvent("wheel", { bubbles: true, cancelable: true, ...init });
  el.dispatchEvent(event);
  return event;
}

function cssRule(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = new RegExp(`(^|\\n)${escaped}\\s*\\{([^}]*)\\}`).exec(globalCss);
  if (!match) throw new Error(`rule ${selector} missing`);
  return match[2];
}

describe("editor timeline scrolling (V13d-gulir)", () => {
  beforeEach(() => localStorage.clear());
  afterEach(() => localStorage.clear());

  describe("lane labels stay aligned with lanes", () => {
    it("lane labels follow vertical scroll", () => {
      render(timeline());
      const scrollEl = getScrollEl();
      scrollEl.scrollTop = 40;
      fireEvent.scroll(scrollEl);
      const inner = document.querySelector<HTMLElement>(".editor-timeline-headers-inner");
      expect(inner?.style.transform).toBe("translateY(-40px)");
    });

    it("label and track rows match per lane", () => {
      render(timeline());
      const labels = [...document.querySelectorAll<HTMLElement>(".editor-timeline-lane-label")];
      const tracks = [...document.querySelectorAll<HTMLElement>(".editor-timeline-track")];
      expect(labels).toHaveLength(tracks.length);
      tracks.forEach((track, index) => {
        expect(labels[index].style.getPropertyValue("--rows")).toBe(track.style.getPropertyValue("--rows"));
      });
      expect(Number(tracks[0].style.getPropertyValue("--rows"))).toBeGreaterThan(1);
    });

    it("labels and ruler spacer never shrink below their lane height", () => {
      expect(cssRule(".editor-timeline-lane-label")).toContain("flex-shrink: 0");
      expect(cssRule(".editor-timeline-ruler-spacer")).toContain("flex-shrink: 0");
    });
  });

  it("shows thin scrollbars only on the timeline scroll container", () => {
    expect(cssRule(".editor-timeline-scroll")).toContain("scrollbar-width: thin");
  });

  describe("mouse wheel", () => {
    it("plain wheel scrolls horizontally", () => {
      render(timeline());
      const scrollEl = getScrollEl();
      const event = wheel(scrollEl, { deltaY: 100 });
      expect(event.defaultPrevented).toBe(true);
      expect(scrollEl.scrollLeft).toBe(100);
      expect(scrollEl.scrollTop).toBe(0);
    });

    it("shift wheel scrolls vertically", () => {
      render(timeline());
      const scrollEl = getScrollEl();
      expect(wheel(scrollEl, { deltaY: 60, shiftKey: true }).defaultPrevented).toBe(true);
      expect(scrollEl.scrollTop).toBe(60);
      // Chrome and Firefox on Windows deliver Shift+wheel as deltaX with deltaY 0.
      wheel(scrollEl, { deltaX: 60, deltaY: 0, shiftKey: true });
      expect(scrollEl.scrollTop).toBe(120);
      expect(scrollEl.scrollLeft).toBe(0);
    });

    it("line mode wheel uses line height", () => {
      render(timeline());
      const scrollEl = getScrollEl();
      wheel(scrollEl, { deltaY: 3, deltaMode: 1 });
      expect(scrollEl.scrollLeft).toBe(48);
    });

    it("horizontal trackpad gesture is left to the browser", () => {
      render(timeline());
      const scrollEl = getScrollEl();
      const event = wheel(scrollEl, { deltaX: 80, deltaY: 5 });
      expect(event.defaultPrevented).toBe(false);
      expect(scrollEl.scrollLeft).toBe(0);
    });

    it("ctrl wheel still zooms", () => {
      const onView = vi.fn();
      render(timeline({ onView }));
      const scrollEl = getScrollEl();
      onView.mockClear();
      const event = wheel(scrollEl, { deltaY: -100, ctrlKey: true });
      expect(event.defaultPrevented).toBe(true);
      expect(onView).toHaveBeenCalledWith(expect.objectContaining({ pxPerSec: expect.any(Number) }));
      const next: TimelineView = onView.mock.calls[0][0];
      expect(next.pxPerSec).toBeGreaterThan(view.pxPerSec);
      expect(scrollEl.scrollLeft).not.toBe(100);
    });
  });

  describe("playhead stays visible while paused", () => {
    it("paused seek outside view scrolls playhead into view", () => {
      const { rerender } = render(timeline({ playerTime: 0 }));
      const scrollEl = getScrollEl();
      rerender(timeline({ playerTime: 50 }));
      const playheadX = 50 * view.pxPerSec;
      expect(playheadX).toBeGreaterThanOrEqual(scrollEl.scrollLeft);
      expect(playheadX).toBeLessThanOrEqual(scrollEl.scrollLeft + SCROLL_CLIENT_WIDTH_PX);
      expect(scrollEl.scrollLeft).toBeGreaterThan(0);
    });

    it("paused seek inside view does not scroll", () => {
      const { rerender } = render(timeline({ playerTime: 0 }));
      const scrollEl = getScrollEl();
      rerender(timeline({ playerTime: 5 }));
      expect(scrollEl.scrollLeft).toBe(0);
    });

    it("manual scroll is not undone while paused", () => {
      const { rerender } = render(timeline({ playerTime: 1 }));
      const scrollEl = getScrollEl();
      scrollEl.scrollLeft = 300;
      fireEvent.scroll(scrollEl);
      rerender(timeline({ playerTime: 1 }));
      expect(scrollEl.scrollLeft).toBe(300);
    });

    it("mount does not jump", () => {
      render(timeline({ playerTime: 50 }));
      expect(getScrollEl().scrollLeft).toBe(0);
    });

    it("label column gets the same rows as the audio track when sfx stack with music", () => {
      const audioDoc: EditDoc = {
        ...makeDoc(),
        audio: {
          ...DEFAULT_AUDIO,
          music: { asset_id: "m1", start: 0, end: null, offset: 0, fade_in: 0, fade_out: 0, auto_level: false },
          sfx: [
            { id: "s1", source: "builtin", sound_id: "pop", start: 1.0, volume: 100, auto: false },
            { id: "s2", source: "builtin", sound_id: "pop", start: 1.1, volume: 100, auto: false },
          ],
        },
      };
      const { container } = render(timeline({ doc: audioDoc }));
      const labels = Array.from(container.querySelectorAll<HTMLElement>(".editor-timeline-lane-label"));
      const tracks = Array.from(container.querySelectorAll<HTMLElement>(".editor-timeline-track"));
      expect(labels).toHaveLength(tracks.length);
      const audioIdx = tracks.findIndex((t) => t.getAttribute("data-lane") === "audio");
      expect(audioIdx).toBeGreaterThanOrEqual(0);
      expect(tracks[audioIdx].style.getPropertyValue("--rows")).toBe("3");
      expect(labels[audioIdx].style.getPropertyValue("--rows")).toBe("3");
    });
  });
});
