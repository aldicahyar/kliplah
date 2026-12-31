import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render } from "@testing-library/react";
import { useRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ClipWithStyleOut, SubtitleLine } from "../api/clips";
import type { KeywordSuggestion } from "../api/keywords";
import { NoticeProvider } from "../components/notice/NoticeProvider";
import { SUGGEST_TIMEOUT_MS, useKeywordStyle, type KeywordStyleControls } from "../editor/keyword/useKeywordStyle";
import { useEditorDoc, type UseEditorDocResult } from "../editor/useEditorDoc";
import { NO_COVER, NO_SOURCE_LABEL, soloGroup } from "./clipFixtures";
import { capsule, queryCapsule } from "./noticeHarness";

const LINE: SubtitleLine = { id: 1, start: 0, end: 4, text: "harga beras naik lagi" };
const FAILED = "Kata kunci belum bisa ditandai otomatis. Klik kata di daftar subtitel, atau coba Tandai otomatis.";
const BLOCKED = "Gaya belum diterapkan karena klip sedang dipangkas atau dirender. Pilih lagi sesudah selesai.";
const preset = (name: string, mode = "keyword") => ({
  type: "applyStylePreset" as const,
  presetStyle: { font_family: name, subtitle: { mode } },
});
const found = (text = LINE.text, marks = [1]): KeywordSuggestion => ({
  lines: [{ id: 1, text, marks }],
  hook_marks: [0],
});

interface Asked {
  body: { lines: unknown[]; hook_text: string };
  signal: AbortSignal | null | undefined;
  answer: (suggestion: KeywordSuggestion) => Promise<void>;
  fail: () => Promise<void>;
}

let asked: Asked[] = [];
let saved: unknown[] = [];
let blocked = false;
let editor: UseEditorDocResult;
let keywords: KeywordStyleControls;

function Harness() {
  editor = useEditorDoc("clip-1", { language: "id", hasFacecam: false });
  const docRef = useRef(editor.doc);
  docRef.current = editor.doc;
  keywords = useKeywordStyle({
    clipId: "clip-1", docRef, ctx: editor.ctx, blocked: blocked || editor.trimPending, dispatch: editor.dispatch,
  });
  return null;
}

function clip(lines: SubtitleLine[]): ClipWithStyleOut {
  return {
    id: "clip-1", project_id: "proj-1", kind: "short", aspect: "9:16", origin: "auto", rank: 1, score: 90,
    llm_score: 90, heatmap_bonus: 0, signal_bonus: 0, category: "insight", reason: "Bagus",
    pieces: [{ project_id: "proj-1", start: 0, end: 10 }], layout_segments: [], auto_layout_segments: null,
    style_override: {}, style: null, overlays: [], hook_text: "Beras mahal", hook_options: [], subtitles: lines,
    captions: {}, status: "ready", needs_rerender: false, output_path: null, materials_status: "ready",
    created_at: "2026-12-01T00:00:00Z", updated_at: "2026-12-01T00:00:00Z",
    effective_style: { font_family: "Anton", subtitle: { mode: "line" } }, materials_stale: false,
    ...NO_SOURCE_LABEL, ...NO_COVER, group: soloGroup("clip-1", "9:16", "ready"),
  };
}

function answerFetch(lines: SubtitleLine[], url: string, init?: RequestInit): Promise<Response> {
  if (init?.method === "PATCH") saved.push(JSON.parse(String(init.body)));
  if (!url.includes("/keywords/suggest")) return Promise.resolve(Response.json(clip(lines)));
  return new Promise((resolve) => {
    const reply = (response: Response) => act(async () => resolve(response));
    asked.push({
      body: JSON.parse(String(init?.body)),
      signal: init?.signal,
      answer: (suggestion) => reply(Response.json(suggestion)),
      fail: () => reply(Response.json({ error: { code: "X", message: "Rusak" } }, { status: 500 })),
    });
  });
}

async function open(lines: SubtitleLine[] = [LINE]) {
  vi.stubGlobal("fetch", vi.fn((url: string, init?: RequestInit) => answerFetch(lines, String(url), init)));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const ui = () => (
    <QueryClientProvider client={client}>
      <NoticeProvider>
        <Harness />
      </NoticeProvider>
    </QueryClientProvider>
  );
  const view = render(ui());
  await act(async () => void (await vi.advanceTimersByTimeAsync(50)));
  return { ...view, ui };
}

const font = () => editor.doc?.style.font_family;
const lineMarks = () => editor.doc?.subtitles[0].marks;

beforeEach(() => {
  asked = [];
  saved = [];
  blocked = false;
  vi.useFakeTimers();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("applyStyle", () => {
  it("puts style and marks on the clip in one undo step", async () => {
    await open();
    act(() => keywords.applyStyle(preset("Bangers")));
    expect(keywords.busy).toBe(true);
    expect(font()).toBe("Anton");
    expect(asked[0].body).toEqual({
      lines: [{ id: 1, text: LINE.text, language: "id" }],
      hook_text: "Beras mahal",
    });
    await asked[0].answer(found());
    expect(keywords.busy).toBe(false);
    expect(font()).toBe("Bangers");
    expect(lineMarks()).toEqual([{ i: 1, by: "auto" }]);
    expect(editor.doc?.hook_marks).toEqual([{ i: 0, by: "auto" }]);
    expect(editor.doc?.subtitles[0].edited).toBeFalsy();
    act(() => editor.undo());
    expect(font()).toBe("Anton");
    expect(lineMarks()).toBeUndefined();
    expect(editor.canUndo).toBe(false);
  });

  it("asks about the lines as the style splits them", async () => {
    await open();
    act(() =>
      keywords.applyStyle({
        type: "applyStylePreset",
        presetStyle: { subtitle: { mode: "keyword", words_per_line: 2 } },
      }),
    );
    expect(asked[0].body.lines).toMatchObject([{ text: "harga beras" }, { text: "naik lagi" }]);
  });

  it("keeps only the last of two quick choices", async () => {
    await open();
    act(() => keywords.applyStyle(preset("Bangers")));
    act(() => keywords.applyStyle(preset("Lilita One")));
    expect(asked[0].signal?.aborted).toBe(true);
    await asked[0].answer(found());
    expect(font()).toBe("Anton");
    await asked[1].answer(found());
    expect(font()).toBe("Lilita One");
    act(() => editor.undo());
    expect(font()).toBe("Anton");
  });

  it("brings no marks after a plain style that was chosen meanwhile", async () => {
    await open();
    act(() => keywords.applyStyle(preset("Bangers")));
    act(() => keywords.applyStyle(preset("Lilita One", "line")));
    await asked[0].answer(found());
    expect(asked).toHaveLength(1);
    expect(font()).toBe("Lilita One");
    expect(lineMarks()).toBeUndefined();
    expect(keywords.busy).toBe(false);
  });

  it("gives way to a style that was changed elsewhere meanwhile", async () => {
    await open();
    act(() => keywords.applyStyle(preset("Bangers")));
    act(() => editor.dispatch({ type: "setStyle", path: ["font_family"], value: "Caveat Brush" }));
    await asked[0].answer(found());
    expect(font()).toBe("Caveat Brush");
    expect(lineMarks()).toBeUndefined();
  });

  it("skips a line whose text changed while waiting", async () => {
    await open();
    act(() => keywords.applyStyle(preset("Bangers")));
    act(() => editor.dispatch({ type: "updateLine", id: 1, text: "lagi naik harga beras" }));
    await asked[0].answer(found());
    expect(font()).toBe("Bangers");
    expect(lineMarks()).toBeUndefined();
  });

  it.each(["error", "timeout"])("still applies the style and says so on %s", async (kind) => {
    await open();
    act(() => keywords.applyStyle(preset("Bangers")));
    if (kind === "error") await asked[0].fail();
    else act(() => void vi.advanceTimersByTime(SUGGEST_TIMEOUT_MS));
    expect(font()).toBe("Bangers");
    expect(lineMarks()).toBeUndefined();
    expect(capsule()).toHaveTextContent(FAILED);
    expect(keywords.busy).toBe(false);
  });

  it("asks nothing for a clip that has marks", async () => {
    await open([{ ...LINE, marks: [{ i: 3, by: "user" }] }]);
    act(() => keywords.applyStyle(preset("Bangers")));
    expect(asked).toHaveLength(0);
    expect(font()).toBe("Bangers");
    expect(lineMarks()).toEqual([{ i: 3, by: "user" }]);
  });

  it("reports the style only once it is on the clip", async () => {
    await open();
    const onApplied = vi.fn();
    act(() => keywords.applyStyle(preset("Bangers"), onApplied));
    expect(onApplied).not.toHaveBeenCalled();
    await asked[0].answer(found());
    expect(onApplied).toHaveBeenCalledOnce();
    act(() => keywords.applyStyle(preset("Lilita One", "line"), onApplied));
    expect(onApplied).toHaveBeenCalledTimes(2);
  });

  it("reports nothing for a style that gave way to a newer one", async () => {
    await open();
    const onApplied = vi.fn();
    act(() => keywords.applyStyle(preset("Bangers"), onApplied));
    act(() => editor.dispatch({ type: "setStyle", path: ["font_family"], value: "Caveat Brush" }));
    await asked[0].answer(found());
    expect(onApplied).not.toHaveBeenCalled();
  });

  it("says so when a trim or render started before the style was applied", async () => {
    const view = await open();
    const onApplied = vi.fn();
    act(() => keywords.applyStyle(preset("Bangers"), onApplied));
    blocked = true;
    view.rerender(view.ui());
    await asked[0].answer(found());
    expect(onApplied).not.toHaveBeenCalled();
    expect(font()).toBe("Anton");
    expect(capsule()).toHaveTextContent(BLOCKED);
  });

  it("saves the style without marks when the editor is left while waiting", async () => {
    const view = await open();
    act(() => keywords.applyStyle(preset("Bangers")));
    view.unmount();
    expect(asked[0].signal?.aborted).toBe(true);
    await act(async () => void (await vi.advanceTimersByTimeAsync(50)));
    expect(saved).toMatchObject([{ style_override: { font_family: "Bangers" } }]);
  });
});

describe("suggestNow", () => {
  it("marks only the title for the title", async () => {
    await open();
    act(() => keywords.suggestNow("hook"));
    await asked[0].answer(found());
    expect(editor.doc?.hook_marks).toEqual([{ i: 0, by: "auto" }]);
    expect(lineMarks()).toBeUndefined();
    expect(queryCapsule()).toBeNull();
  });

  it("says when no word fits", async () => {
    await open();
    act(() => keywords.suggestNow("all"));
    await asked[0].answer({ lines: [{ id: 1, text: LINE.text, marks: [] }], hook_marks: [] });
    expect(capsule()).toHaveTextContent("Tidak ada kata yang cocok. Klik sendiri kata di daftar subtitel.");
    expect(editor.canUndo).toBe(false);
  });

  it("does not drop a style that still waits for its marks", async () => {
    await open();
    act(() => keywords.applyStyle(preset("Bangers")));
    act(() => keywords.suggestNow("all"));
    expect(asked).toHaveLength(1);
    await asked[0].answer(found());
    expect(font()).toBe("Bangers");
  });
});
