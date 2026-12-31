import { act, createEvent, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { DEFAULT_AUDIO, type ClipAudio } from "../editor/audio/clipAudio";
import { AUDIO_SFX_MIME } from "../editor/audio/audioUi";
import type { SoundCatalog } from "../editor/audio/soundCatalog";
import type { DocContext, EditDoc } from "../editor/doc";
import { buildAudioBlocks, packRowsPx } from "../editor/timeline/audioTrack";
import { EditorTimeline } from "../editor/timeline/EditorTimeline";
import type { TimelineView } from "../editor/timelineMath";

function makeDoc(audio: ClipAudio): EditDoc {
  return {
    aspect: "9:16",
    source_label_on: false,
    source_credit_on: false,
    cover: null,
    bumpers: null,
    pieces: [{ project_id: "p1", start: 0, end: 20 }],
    hook_text: "Hook",
    hook_marks: [],
    subtitles: [],
    overlays: [],
    layout_segments: [{ piece_index: 0, user_override: false, start: 0, end: 20, layout: "fit_blur", params: {} }],
    effects: [],
    audio,
    style: {},
  };
}

const CTX: DocContext = { duration: 20, language: "id", boundaries: [], hasFacecam: false, autoLayout: null };
const VIEW: TimelineView = { pxPerSec: 40, scrollLeft: 0, width: 800 };

const CATALOG: SoundCatalog = {
  status: "ready",
  list: [
    { key: "builtin:pop", source: "builtin", id: "pop", kind: "sfx", name: "Pop", duration: 0.1, url: "/pop.flac", hidden: false },
    { key: "asset:m1", source: "asset", id: "m1", kind: "music", name: "Lagu Utama", duration: 4, url: "/m1.flac", hidden: false },
  ],
  find: (k) => CATALOG.list.find((s) => s.key === k) ?? null,
  retry: vi.fn(),
};

describe("audioTrack pure helpers", () => {
  it("sfx closer than 12 px go to separate rows and music is always the last row", () => {
    const rows = packRowsPx(
      [
        { start: 1.0, end: 1.05 },
        { start: 1.1, end: 1.15 },
      ],
      40, // 0.1s = 4px < 12px
      12,
    );
    expect(rows).toEqual([0, 1]);

    const built = buildAudioBlocks(
      {
        ...DEFAULT_AUDIO,
        music: { asset_id: "m1", start: 0, end: null, offset: 0, fade_in: 0, fade_out: 0, auto_level: false },
        sfx: [
          { id: "s1", source: "builtin", sound_id: "pop", start: 1.0, volume: 100, auto: false },
          { id: "s2", source: "builtin", sound_id: "pop", start: 1.1, volume: 100, auto: true },
        ],
      },
      20,
      40,
      CATALOG,
    );
    expect(built.blocks.find((b) => b.id === "s1")?.row).toBe(0);
    expect(built.blocks.find((b) => b.id === "s2")?.row).toBe(1);
    expect(built.blocks.find((b) => b.id === "music")?.row).toBe(2);
    expect(built.rowCount).toBe(3);
  });
});

describe("EditorTimeline audio lane", () => {
  it("pressing the outer third of a 12 px sfx moves it and selecting one sfx highlights only that sfx", () => {
    const preview = vi.fn();
    const commit = vi.fn();
    const onSelect = vi.fn();
    const doc = makeDoc({
      ...DEFAULT_AUDIO,
      sfx: [
        { id: "s1", source: "builtin", sound_id: "pop", start: 2.0, volume: 100, auto: false },
        { id: "s2", source: "builtin", sound_id: "pop", start: 5.0, volume: 100, auto: true },
      ],
    });
    const { container } = render(
      <EditorTimeline
        doc={doc}
        ctx={CTX}
        view={VIEW}
        onView={vi.fn()}
        playerTime={0}
        seek={vi.fn()}
        selection={{ kind: "sfx", id: "s1" }}
        onSelect={onSelect}
        mode="lengkap"
        onMode={vi.fn()}
        preview={preview}
        commit={commit}
        sounds={CATALOG}
      />,
    );
    const b1 = container.querySelector('[data-kind="sfx"][data-id="s1"]') as HTMLButtonElement;
    const b2 = container.querySelector('[data-kind="sfx"][data-id="s2"]') as HTMLButtonElement;
    expect(b1.classList.contains("is-selected")).toBe(true);
    expect(b2.classList.contains("is-selected")).toBe(false);
    expect(b2.classList.contains("is-auto")).toBe(true);

    b1.getBoundingClientRect = () => ({ left: 80, right: 92, top: 0, bottom: 20, width: 12, height: 20, x: 80, y: 0, toJSON: () => {} });
    // Press outer-left third (clientX = 81)
    fireEvent(b1, new MouseEvent("pointerdown", { bubbles: true, button: 0, clientX: 81 }));
    act(() => {
      fireEvent(window, new MouseEvent("pointermove", { bubbles: true, clientX: 121 }));
      fireEvent(window, new MouseEvent("pointerup", { bubbles: true, clientX: 121 }));
    });
    expect(preview).toHaveBeenCalledWith({ type: "updateSfx", id: "s1", patch: { start: 3 } });
    expect(commit).toHaveBeenCalledTimes(1);
  });

  it("alt+arrow moves sfx 0.1 s, dropping a library sound adds it there, and missing sound can be deleted", () => {
    const preview = vi.fn();
    const dispatch = vi.fn();
    const onSelect = vi.fn();
    const doc = makeDoc({
      ...DEFAULT_AUDIO,
      sfx: [{ id: "gone", source: "asset", sound_id: "missing-id", start: 4.0, volume: 100, auto: false }],
    });
    const { container } = render(
      <EditorTimeline
        doc={doc}
        ctx={CTX}
        view={VIEW}
        onView={vi.fn()}
        playerTime={0}
        seek={vi.fn()}
        selection={{ kind: "sfx", id: "gone" }}
        onSelect={onSelect}
        mode="lengkap"
        onMode={vi.fn()}
        preview={preview}
        dispatch={dispatch}
        sounds={CATALOG}
      />,
    );
    const missingBtn = screen.getByRole("button", { name: /Berkas tidak ditemukan/i });
    fireEvent.keyDown(missingBtn, { key: "ArrowRight", altKey: true });
    expect(preview).toHaveBeenCalledWith({ type: "updateSfx", id: "gone", patch: { start: 4.1 } });

    fireEvent.contextMenu(missingBtn);
    fireEvent.click(screen.getByRole("menuitem", { name: "Hapus" }));
    expect(dispatch).toHaveBeenCalledWith({ type: "removeSfx", id: "gone" });

    const track = container.querySelector('.editor-timeline-track[data-lane="audio"]') as HTMLElement;
    track.getBoundingClientRect = () => ({ left: 0, right: 800, top: 0, bottom: 24, width: 800, height: 24, x: 0, y: 0, toJSON: () => {} });
    const dropEv = createEvent.drop(track);
    Object.defineProperty(dropEv, "clientX", { value: 200 });
    Object.defineProperty(dropEv, "dataTransfer", {
      value: {
        types: [AUDIO_SFX_MIME],
        getData: (t: string) => (t === AUDIO_SFX_MIME ? JSON.stringify({ source: "builtin", soundId: "pop" }) : ""),
      },
    });
    fireEvent(track, dropEv);
    expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({ type: "addSfx", source: "builtin", soundId: "pop", t: 5 }));
  });

  it("row count does not shrink while dragging an sfx away from overlap", () => {
    const doc = makeDoc({
      ...DEFAULT_AUDIO,
      sfx: [
        { id: "s1", source: "builtin", sound_id: "pop", start: 2.0, volume: 100, auto: false },
        { id: "s2", source: "builtin", sound_id: "pop", start: 2.1, volume: 100, auto: false },
      ],
    });
    const { container, rerender } = render(
      <EditorTimeline
        doc={doc}
        ctx={CTX}
        view={VIEW}
        onView={vi.fn()}
        playerTime={0}
        seek={vi.fn()}
        selection={null}
        onSelect={vi.fn()}
        mode="lengkap"
        onMode={vi.fn()}
        sounds={CATALOG}
      />,
    );
    const track = container.querySelector('.editor-timeline-track[data-lane="audio"]') as HTMLElement;
    expect(track.style.getPropertyValue("--rows")).toBe("2");

    const b1 = container.querySelector('[data-kind="sfx"][data-id="s1"]') as HTMLButtonElement;
    b1.getBoundingClientRect = () => ({ left: 80, right: 92, top: 0, bottom: 20, width: 12, height: 20, x: 80, y: 0, toJSON: () => {} });
    fireEvent(b1, new MouseEvent("pointerdown", { bubbles: true, button: 0, clientX: 86 }));
    act(() => {
      fireEvent(window, new MouseEvent("pointermove", { bubbles: true, clientX: 280 }));
    });

    const movedDoc = makeDoc({
      ...DEFAULT_AUDIO,
      sfx: [
        { id: "s1", source: "builtin", sound_id: "pop", start: 7.0, volume: 100, auto: false },
        { id: "s2", source: "builtin", sound_id: "pop", start: 2.1, volume: 100, auto: false },
      ],
    });
    rerender(
      <EditorTimeline
        doc={movedDoc}
        ctx={CTX}
        view={VIEW}
        onView={vi.fn()}
        playerTime={0}
        seek={vi.fn()}
        selection={null}
        onSelect={vi.fn()}
        mode="lengkap"
        onMode={vi.fn()}
        sounds={CATALOG}
      />,
    );
    expect(track.style.getPropertyValue("--rows")).toBe("2");
    fireEvent.pointerUp(window);
    expect(track.style.getPropertyValue("--rows")).toBe("1");
  });

  it("marks the quiet parts under the music, only while it rises by itself", () => {
    const timeline = (on: boolean) => (
      <EditorTimeline
        doc={makeDoc({
          ...DEFAULT_AUDIO,
          music: { asset_id: "m1", start: 2, end: 10, offset: 0, fade_in: 0, fade_out: 0, auto_level: on },
        })}
        ctx={CTX}
        view={VIEW}
        onView={vi.fn()}
        playerTime={0}
        seek={vi.fn()}
        selection={null}
        onSelect={vi.fn()}
        mode="lengkap"
        onMode={vi.fn()}
        preview={vi.fn()}
        commit={vi.fn()}
        sounds={CATALOG}
        quiet={[{ start: 4, end: 6 }, { start: 9, end: 12 }, { start: 15, end: 17 }]}
      />
    );
    const { container, rerender } = render(timeline(true));
    const bands = Array.from(container.querySelectorAll<HTMLElement>(".editor-audio-quiet"));
    expect(bands.map((b) => [b.style.left, b.style.width])).toEqual([["80px", "80px"], ["280px", "40px"]]);
    expect(bands[0].closest('[aria-hidden="true"]')).not.toBeNull();
    rerender(timeline(false));
    expect(container.querySelector(".editor-audio-quiet")).toBeNull();
  });
});
