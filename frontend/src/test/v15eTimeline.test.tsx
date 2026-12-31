import { useState } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { DEFAULT_AUDIO } from "../editor/audio/clipAudio";
import { reduceDoc, type DocContext, type EditAction, type EditDoc } from "../editor/doc";
import { EditorTimeline } from "../editor/timeline/EditorTimeline";
import type { TimelineView } from "../editor/timelineMath";

function makeDoc(overrides: Partial<EditDoc> = {}): EditDoc {
  return {
    aspect: "9:16",
    pieces: [{ project_id: "p1", start: 0, end: 15 }],
    hook_text: "Hook",
    hook_marks: [],
    subtitles: [],
    audio: DEFAULT_AUDIO,
    source_label_on: false,
    source_credit_on: false,
    cover: null,
    bumpers: null,
    overlays: [
      {
        id: "stk-1",
        type: "sticker",
        start: 2.0,
        end: 6.0,
        x: 0.5,
        y: 0.5,
        rotation: 0,
        source: { kind: "emoji", emoji: "😀" },
        style: {
          size: 180,
          opacity: 1,
          animation: null,
          keyframes: [
            { t: -0.5, x: 0.1, y: 0.5, scale: 1, opacity: 1, ease: "linear" }, // outside left
            { t: 0.5, x: 0.2, y: 0.5, scale: 1, opacity: 1, ease: "easeInOutSine" }, // abs 2.5
            { t: 2.0, x: 0.8, y: 0.5, scale: 1.4, opacity: 0.6, ease: "linear" }, // abs 4.0
            { t: 5.0, x: 0.9, y: 0.5, scale: 1, opacity: 1, ease: "linear" }, // outside right
          ],
        },
      },
    ],
    effects: [
      {
        id: "z-pan",
        type: "zoom",
        start: 1.0,
        end: 4.0,
        scale: 1.3,
        x: 0.3,
        y: 0.5,
        end_x: 0.7,
        end_y: 0.5,
        motion: "smooth",
      },
      {
        id: "z-static",
        type: "zoom",
        start: 6.0,
        end: 8.0,
        scale: 1.4,
        x: 0.5,
        y: 0.5,
        motion: "instant",
      },
    ],
    layout_segments: [
      { start: 0, end: 15, layout: "fit_blur", params: {}, piece_index: 0, user_override: false },
    ],
    style: { hook: { enabled: false, duration: 3 } },
    ...overrides,
  };
}

const ctx: DocContext = {
  duration: 15,
  language: "id",
  boundaries: [],
  hasFacecam: false,
  autoLayout: null,
};

const view: TimelineView = { pxPerSec: 40, scrollLeft: 0, width: 800 };

describe("V15e timeline keyframe diamonds and pan icon", () => {
  it("diamonds rendered only inside block", () => {
    render(
      <EditorTimeline
        doc={makeDoc()}
        ctx={ctx}
        view={view}
        onView={vi.fn()}
        playerTime={2.5}
        playing={false}
        seek={vi.fn()}
        selection={null}
        onSelect={vi.fn()}
        mode="sederhana"
        onMode={vi.fn()}
      />,
    );
    expect(screen.getByRole("button", { name: "Keyframe 00:02,50" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Keyframe 00:04,00" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Keyframe 00:01,50" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Keyframe 00:07,00" })).toBeNull();
  });

  it("click diamond selects sticker and moves playhead", () => {
    const onSelect = vi.fn();
    const seek = vi.fn();
    render(
      <EditorTimeline
        doc={makeDoc()}
        ctx={ctx}
        view={view}
        onView={vi.fn()}
        playerTime={0}
        playing={false}
        seek={seek}
        selection={null}
        onSelect={onSelect}
        mode="sederhana"
        onMode={vi.fn()}
      />,
    );
    const d = screen.getByRole("button", { name: "Keyframe 00:04,00" });
    fireEvent.click(d);
    expect(onSelect).toHaveBeenCalledWith({ kind: "overlay", id: "stk-1" });
    expect(seek).toHaveBeenCalledWith(4.0);
  });

  it("drag diamond clamps and snaps to playhead with one history commit", () => {
    const preview = vi.fn();
    const commit = vi.fn();
    render(
      <EditorTimeline
        doc={makeDoc()}
        ctx={ctx}
        view={view}
        onView={vi.fn()}
        playerTime={3.1}
        playing={false}
        seek={vi.fn()}
        selection={{ kind: "overlay", id: "stk-1" }}
        onSelect={vi.fn()}
        mode="sederhana"
        onMode={vi.fn()}
        snapEnabled={true}
        preview={preview}
        commit={commit}
      />,
    );
    // kf[1] at t=0.5 (abs 2.5 -> x=100). Drag +22px -> t=1.05 (abs 3.05, 2px from playhead 3.1 -> snaps to 3.1 -> t=1.1!)
    const d = screen.getByRole("button", { name: "Keyframe 00:02,50" });
    fireEvent(d, new MouseEvent("pointerdown", { bubbles: true, clientX: 100, button: 0 }));
    fireEvent(window, new MouseEvent("pointermove", { bubbles: true, clientX: 122 }));
    fireEvent(window, new MouseEvent("pointerup", { bubbles: true, clientX: 122 }));
    expect(preview).toHaveBeenLastCalledWith({
      type: "moveStickerKeyframe",
      id: "stk-1",
      index: 1,
      t: expect.closeTo(1.1, 2),
    });
    expect(commit).toHaveBeenCalledTimes(1);
  });

  it("context menu removes keyframe", () => {
    const dispatch = vi.fn();
    render(
      <EditorTimeline
        doc={makeDoc()}
        ctx={ctx}
        view={view}
        onView={vi.fn()}
        playerTime={2.5}
        playing={false}
        seek={vi.fn()}
        selection={null}
        onSelect={vi.fn()}
        mode="sederhana"
        onMode={vi.fn()}
        dispatch={dispatch}
      />,
    );
    const d = screen.getByRole("button", { name: "Keyframe 00:02,50" });
    fireEvent.contextMenu(d, { clientX: 100, clientY: 50 });
    fireEvent.click(screen.getByRole("menuitem", { name: "Hapus keyframe" }));
    expect(dispatch).toHaveBeenCalledWith({
      type: "removeStickerKeyframe",
      id: "stk-1",
      index: 1,
      at: 2.5,
    });
  });

  it("delete key on diamond removes only keyframe and stops window propagation", () => {
    const dispatch = vi.fn();
    const winKeySpy = vi.fn();
    window.addEventListener("keydown", winKeySpy);
    try {
      render(
        <EditorTimeline
          doc={makeDoc()}
          ctx={ctx}
          view={view}
          onView={vi.fn()}
          playerTime={2.5}
          playing={false}
          seek={vi.fn()}
          selection={{ kind: "overlay", id: "stk-1" }}
          onSelect={vi.fn()}
          mode="sederhana"
          onMode={vi.fn()}
          dispatch={dispatch}
        />,
      );
      const d = screen.getByRole("button", { name: "Keyframe 00:02,50" });
      d.focus();
      fireEvent.keyDown(d, { key: "Delete" });
      expect(dispatch).toHaveBeenCalledWith({
        type: "removeStickerKeyframe",
        id: "stk-1",
        index: 1,
        at: 2.5,
      });
      expect(dispatch).not.toHaveBeenCalledWith(expect.objectContaining({ type: "removeOverlay" }));
      expect(winKeySpy).not.toHaveBeenCalled();
    } finally {
      window.removeEventListener("keydown", winKeySpy);
    }
  });

  it("panned zoom block shows pan icon while static block does not", () => {
    render(
      <EditorTimeline
        doc={makeDoc()}
        ctx={ctx}
        view={view}
        onView={vi.fn()}
        playerTime={2.0}
        playing={false}
        seek={vi.fn()}
        selection={null}
        onSelect={vi.fn()}
        mode="sederhana"
        onMode={vi.fn()}
      />,
    );
    const panIcons = screen.getAllByTestId("zoom-pan-icon");
    expect(panIcons).toHaveLength(1);
    expect(screen.getByRole("button", { name: "Zoom 1,3x, halus, geser pusat" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Zoom 1,4x, punch-in" })).toBeInTheDocument();
  });

  it("overlapping stickers place keyframe diamonds on each block row and drag targets the right sticker", () => {
    const overlappingDoc = makeDoc({
      overlays: [
        {
          id: "stk-a",
          type: "sticker",
          start: 2.0,
          end: 6.0,
          x: 0.4,
          y: 0.5,
          rotation: 0,
          source: { kind: "emoji", emoji: "😀" },
          style: {
            size: 160,
            opacity: 1,
            animation: null,
            keyframes: [{ t: 4.0, x: 0.4, y: 0.5, scale: 1, opacity: 1, ease: "linear" }],
          },
        },
        {
          id: "stk-b",
          type: "sticker",
          start: 3.0,
          end: 7.0,
          x: 0.6,
          y: 0.5,
          rotation: 0,
          source: { kind: "emoji", emoji: "🔥" },
          style: {
            size: 160,
            opacity: 1,
            animation: null,
            keyframes: [{ t: 3.0, x: 0.6, y: 0.5, scale: 1, opacity: 1, ease: "linear" }],
          },
        },
      ],
    });
    const preview = vi.fn();
    const onSelect = vi.fn();
    render(
      <EditorTimeline
        doc={overlappingDoc}
        ctx={ctx}
        view={view}
        onView={vi.fn()}
        playerTime={0}
        playing={false}
        seek={vi.fn()}
        selection={null}
        onSelect={onSelect}
        mode="sederhana"
        onMode={vi.fn()}
        snapEnabled={false}
        preview={preview}
        commit={vi.fn()}
      />,
    );

    const blockA = screen.getByRole("button", { name: "Emoji, 00:02,00 sampai 00:06,00" });
    const blockB = screen.getByRole("button", { name: "Emoji, 00:03,00 sampai 00:07,00" });
    const rowA = Number(blockA.style.getPropertyValue("--row"));
    const rowB = Number(blockB.style.getPropertyValue("--row"));
    expect(rowA).toBe(0);
    expect(rowB).toBe(1);

    const diamonds = screen.getAllByRole("button", { name: "Keyframe 00:06,00" });
    expect(diamonds).toHaveLength(2);
    expect(diamonds[0].style.top).toBe(`${rowA * 24 + 12}px`);
    expect(diamonds[1].style.top).toBe(`${rowB * 24 + 12}px`);

    fireEvent(diamonds[0], new MouseEvent("pointerdown", { bubbles: true, clientX: 240, button: 0 }));
    fireEvent(window, new MouseEvent("pointermove", { bubbles: true, clientX: 200 }));
    fireEvent(window, new MouseEvent("pointerup", { bubbles: true, clientX: 200 }));
    expect(preview).toHaveBeenLastCalledWith({
      type: "moveStickerKeyframe",
      id: "stk-a",
      index: 0,
      t: expect.closeTo(3.0, 2),
    });
    expect(preview).not.toHaveBeenCalledWith(expect.objectContaining({ id: "stk-b" }));

    // Trailing click from the drag is suppressed; simulate a fresh clean click on row 0's diamond.
    fireEvent.click(diamonds[0]);
    expect(onSelect).not.toHaveBeenCalled();

    fireEvent(diamonds[0], new MouseEvent("pointerdown", { bubbles: true, clientX: 200, button: 0 }));
    fireEvent(window, new MouseEvent("pointerup", { bubbles: true, clientX: 200 }));
    fireEvent.click(diamonds[0]);
    expect(onSelect).toHaveBeenCalledWith({ kind: "overlay", id: "stk-a" });
    expect(onSelect).not.toHaveBeenCalledWith({ kind: "overlay", id: "stk-b" });
  });

  function makeDragHarness() {
    const initialDoc = makeDoc();
    const history: EditDoc[] = [];
    const previewSpy = vi.fn();
    const commitSpy = vi.fn();
    const cancelSpy = vi.fn();
    let currentDoc = initialDoc;
    let committedDoc = initialDoc;

    function Harness() {
      const [doc, setDoc] = useState(initialDoc);
      currentDoc = doc;
      return (
        <EditorTimeline
          doc={doc}
          ctx={ctx}
          view={view}
          onView={vi.fn()}
          playerTime={0}
          playing={false}
          seek={vi.fn()}
          selection={{ kind: "overlay", id: "stk-1" }}
          onSelect={vi.fn()}
          mode="sederhana"
          onMode={vi.fn()}
          snapEnabled={false}
          preview={(action: EditAction) => {
            previewSpy(action);
            setDoc((prev) => reduceDoc(prev, action, ctx));
          }}
          commit={() => {
            commitSpy();
            setDoc((prev) => {
              history.push(committedDoc);
              committedDoc = prev;
              return prev;
            });
          }}
          cancel={() => {
            cancelSpy();
            setDoc(committedDoc);
          }}
        />
      );
    }

    return {
      initialDoc,
      history,
      previewSpy,
      commitSpy,
      cancelSpy,
      getDoc: () => currentDoc,
      Harness,
    };
  }

  it("pointercancel during diamond drag calls cancel, does not commit, and leaves doc/history unchanged", () => {
    const harness = makeDragHarness();
    render(<harness.Harness />);
    const d = screen.getByRole("button", { name: "Keyframe 00:02,50" });
    fireEvent(d, new MouseEvent("pointerdown", { bubbles: true, clientX: 100, button: 0 }));
    fireEvent(window, new MouseEvent("pointermove", { bubbles: true, clientX: 140 }));
    expect(harness.previewSpy).toHaveBeenCalled();
    expect(harness.getDoc()).not.toEqual(harness.initialDoc);

    fireEvent(window, new MouseEvent("pointercancel", { bubbles: true }));
    expect(harness.cancelSpy).toHaveBeenCalledTimes(1);
    expect(harness.commitSpy).not.toHaveBeenCalled();
    expect(harness.getDoc()).toEqual(harness.initialDoc);
    expect(harness.history).toHaveLength(0);
  });

  it("Escape during diamond drag cancels preview, prevents default, does not commit, and leaves doc/history unchanged", () => {
    const harness = makeDragHarness();
    render(<harness.Harness />);
    const d = screen.getByRole("button", { name: "Keyframe 00:02,50" });
    fireEvent(d, new MouseEvent("pointerdown", { bubbles: true, clientX: 100, button: 0 }));
    fireEvent(window, new MouseEvent("pointermove", { bubbles: true, clientX: 140 }));
    expect(harness.getDoc()).not.toEqual(harness.initialDoc);

    const escEvent = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
    act(() => {
      window.dispatchEvent(escEvent);
    });
    expect(escEvent.defaultPrevented).toBe(true);
    expect(harness.cancelSpy).toHaveBeenCalledTimes(1);
    expect(harness.commitSpy).not.toHaveBeenCalled();
    expect(harness.getDoc()).toEqual(harness.initialDoc);
    expect(harness.history).toHaveLength(0);
  });

  it("drag then pointerup then trailing click commits once without firing onSelect or seek, and clean click fires once", () => {
    const onSelect = vi.fn();
    const seek = vi.fn();
    const commit = vi.fn();
    render(
      <EditorTimeline
        doc={makeDoc()}
        ctx={ctx}
        view={view}
        onView={vi.fn()}
        playerTime={0}
        playing={false}
        seek={seek}
        selection={null}
        onSelect={onSelect}
        mode="sederhana"
        onMode={vi.fn()}
        snapEnabled={false}
        preview={vi.fn()}
        commit={commit}
      />,
    );
    const d = screen.getByRole("button", { name: "Keyframe 00:02,50" });
    fireEvent(d, new MouseEvent("pointerdown", { bubbles: true, clientX: 100, button: 0 }));
    fireEvent(window, new MouseEvent("pointermove", { bubbles: true, clientX: 140 }));
    fireEvent(window, new MouseEvent("pointerup", { bubbles: true, clientX: 140 }));
    fireEvent.click(d);
    expect(commit).toHaveBeenCalledTimes(1);
    expect(onSelect).not.toHaveBeenCalled();
    expect(seek).not.toHaveBeenCalled();

    fireEvent(d, new MouseEvent("pointerdown", { bubbles: true, clientX: 100, button: 0 }));
    fireEvent(window, new MouseEvent("pointerup", { bubbles: true, clientX: 100 }));
    fireEvent.click(d);
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(seek).toHaveBeenCalledTimes(1);
  });

  it("unmounting mid-drag removes all window event listeners and ignores subsequent pointermove", () => {
    const preview = vi.fn();
    const removeSpy = vi.spyOn(window, "removeEventListener");
    try {
      const { unmount } = render(
        <EditorTimeline
          doc={makeDoc()}
          ctx={ctx}
          view={view}
          onView={vi.fn()}
          playerTime={0}
          playing={false}
          seek={vi.fn()}
          selection={{ kind: "overlay", id: "stk-1" }}
          onSelect={vi.fn()}
          mode="sederhana"
          onMode={vi.fn()}
          snapEnabled={false}
          preview={preview}
          commit={vi.fn()}
        />,
      );
      const d = screen.getByRole("button", { name: "Keyframe 00:02,50" });
      fireEvent(d, new MouseEvent("pointerdown", { bubbles: true, clientX: 100, button: 0 }));
      fireEvent(window, new MouseEvent("pointermove", { bubbles: true, clientX: 140 }));
      preview.mockClear();
      removeSpy.mockClear();

      unmount();
      const removedTypes = removeSpy.mock.calls.map(([type]) => type);
      expect(removedTypes).toContain("pointermove");
      expect(removedTypes).toContain("pointerup");
      expect(removedTypes).toContain("pointercancel");
      expect(removedTypes).toContain("keydown");

      fireEvent(window, new MouseEvent("pointermove", { bubbles: true, clientX: 180 }));
      expect(preview).not.toHaveBeenCalled();
    } finally {
      removeSpy.mockRestore();
    }
  });
});
