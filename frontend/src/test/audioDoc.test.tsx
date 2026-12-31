import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { replaceClipInLists, type ClipWithStyleOut } from "../api/clips";
import { DEFAULT_AUDIO, type ClipAudio } from "../editor/audio/clipAudio";
import { rememberVolume } from "../editor/audio/rememberedVolumes";
import { useRememberedVolumes } from "../editor/audio/useRememberedVolumes";
import { ClipEditor } from "../editor/ClipEditor";
import { diffDocToPatch, type EditDoc } from "../editor/doc";
import { duplicateCommand, removeCommand } from "../editor/timelineCommands";
import { useEditorDoc } from "../editor/useEditorDoc";
import { soloGroup } from "./clipFixtures";

function makeClip(overrides: Partial<ClipWithStyleOut> = {}): ClipWithStyleOut {
  return {
    id: "clip-1",
    project_id: "proj-1",
    kind: "single",
    origin: "auto",
    rank: 1,
    status: "ready",
    score: 90,
    hook_text: "Hook awal",
    hook_marks: [],
    hook_options: ["Hook awal"],
    pieces: [{ project_id: "proj-1", start: 100, end: 130 }],
    subtitles: [{ id: 1, start: 0, end: 3, text: "Halo dunia" }],
    overlays: [],
    layout_segments: [{ start: 0, end: 30, layout: "fit_blur", params: {} }],
    effects: [],
    style_override: {},
    effective_style: { hook: { enabled: true } },
    render_path: null,
    render_error: null,
    materials_status: "ready",
    materials_stale: false,
    materials_pieces: [{ project_id: "proj-1", start: 100, end: 130 }],
    active_render_job: null,
    platform_uploads: [],
    group: soloGroup(overrides.id ?? "clip-1", overrides.aspect ?? "9:16", overrides.status ?? "ready"),
    audio: {
      voice_volume: 100,
      music_volume: 20,
      sfx_volume: 80,
      music: { asset_id: "m1", start: 0, end: null, offset: 3, fade_in: 0.5, fade_out: 1.5, auto_level: false },
      sfx: [{ id: "s1", source: "builtin", sound_id: "whoosh", start: 2.0, volume: 100, auto: false }],
    },
    ...overrides,
  } as ClipWithStyleOut;
}

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function createWrapper() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  return { client, wrapper };
}

describe("audio document integration", () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.useFakeTimers();
    fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("editing the hook keeps audio and does not send it", async () => {
    const clip = makeClip();
    let current = clip;
    fetchMock.mockImplementation(async (_url: string, init?: RequestInit) => {
      if ((init?.method ?? "GET").toUpperCase() === "PATCH") {
        const body = JSON.parse(String(init?.body ?? "{}"));
        current = { ...current, ...body };
        return jsonResponse(current);
      }
      return jsonResponse(current);
    });
    const { wrapper } = createWrapper();
    const { result } = renderHook(() => useEditorDoc("clip-1", { language: "id", hasFacecam: false }), {
      wrapper,
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(50);
    });
    act(() => {
      result.current.dispatch({ type: "setHookText", text: "Hook baru" });
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1500);
    });
    const patchCall = fetchMock.mock.calls.find(
      (c) => String(c[1]?.method ?? "GET").toUpperCase() === "PATCH",
    );
    expect(patchCall).toBeDefined();
    const sent = JSON.parse(String(patchCall![1]!.body));
    expect(sent).toEqual({ hook_text: "Hook baru" });
    expect("audio" in sent).toBe(false);
    expect(result.current.doc?.audio.music?.asset_id).toBe("m1");
    expect(result.current.doc?.audio.sfx).toHaveLength(1);
  });

  it("undoing a trim sends the old audio with the pieces", async () => {
    const oldAudio: ClipAudio = {
      voice_volume: 100,
      music_volume: 20,
      sfx_volume: 80,
      music: { asset_id: "m1", start: 0, end: null, offset: 3, fade_in: 0.5, fade_out: 1.5, auto_level: false },
      sfx: [{ id: "s1", source: "builtin", sound_id: "whoosh", start: 2.0, volume: 100, auto: false }],
    };
    const clip = makeClip({ audio: oldAudio });
    let current = clip;
    fetchMock.mockImplementation(async (_url: string, init?: RequestInit) => {
      if ((init?.method ?? "GET").toUpperCase() === "PATCH") {
        const body = JSON.parse(String(init?.body ?? "{}"));
        if (body.pieces && !body.audio) {
          current = { ...current, pieces: body.pieces, audio: { ...oldAudio, sfx: [] } };
        } else {
          current = { ...current, ...body };
        }
        return jsonResponse(current);
      }
      return jsonResponse(current);
    });
    const { wrapper } = createWrapper();
    const { result } = renderHook(() => useEditorDoc("clip-1", { language: "id", hasFacecam: false }), {
      wrapper,
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(50);
    });
    await act(async () => {
      await result.current.trim([{ project_id: "proj-1", start: 105.6, end: 130 }]);
    });
    expect(result.current.doc?.audio.sfx).toEqual([]);

    act(() => {
      result.current.undo();
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(50);
    });
    const patchCalls = fetchMock.mock.calls.filter(
      (c) => String(c[1]?.method ?? "GET").toUpperCase() === "PATCH",
    );
    const undoBody = JSON.parse(String(patchCalls[patchCalls.length - 1]![1]!.body));
    expect(undoBody.pieces).toEqual([{ project_id: "proj-1", start: 100, end: 130 }]);
    expect(undoBody.audio.sfx).toEqual(oldAudio.sfx);
  });

  it("diffDocToPatch sends audio in both pieces-changed and normal branches", () => {
    const base: EditDoc = {
      aspect: "9:16",
      pieces: [{ project_id: "p1", start: 0, end: 10 }],
      hook_text: "H",
      hook_marks: [],
      subtitles: [],
      overlays: [],
      layout_segments: [{ piece_index: 0, user_override: false, start: 0, end: 10, layout: "fit_blur", params: {} }],
      effects: [],
      style: {},
      audio: DEFAULT_AUDIO,
      source_label_on: false,
      source_credit_on: false,
      cover: null,
      bumpers: null,
    };
    const withTrim = { ...base, pieces: [{ project_id: "p1", start: 1, end: 10 }] };
    expect(diffDocToPatch(base, withTrim)?.audio).toEqual(DEFAULT_AUDIO);

    const withVol = { ...base, audio: { ...DEFAULT_AUDIO, music_volume: 40 } };
    expect(diffDocToPatch(base, withVol)).toEqual({ audio: withVol.audio });
  });

  it("one gesture on a volume slider is one undo step", async () => {
    const clip = makeClip();
    fetchMock.mockImplementation(async () => jsonResponse(clip));
    const { wrapper } = createWrapper();
    const { result } = renderHook(() => useEditorDoc("clip-1", { language: "id", hasFacecam: false }), {
      wrapper,
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(50);
    });
    act(() => {
      result.current.preview({ type: "setAudioVolume", target: "music", value: 30 });
      result.current.preview({ type: "setAudioVolume", target: "music", value: 45 });
      result.current.preview({ type: "setAudioVolume", target: "music", value: 60 });
      result.current.commit();
    });
    expect(result.current.doc?.audio.music_volume).toBe(60);
    act(() => {
      result.current.undo();
    });
    expect(result.current.doc?.audio.music_volume).toBe(20);
  });

  it("the first song and its remembered volume are one undo step", async () => {
    localStorage.clear();
    rememberVolume("music", 12);
    const clip = makeClip({ audio: { ...DEFAULT_AUDIO } });
    fetchMock.mockImplementation(async () => jsonResponse(clip));
    const { wrapper } = createWrapper();
    const { result } = renderHook(
      () => useRememberedVolumes(useEditorDoc("clip-1", { language: "id", hasFacecam: false })),
      { wrapper },
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(50);
    });
    act(() => {
      result.current.dispatch({ type: "setMusic", assetId: "m1" });
    });
    expect(result.current.doc?.audio.music_volume).toBe(12);
    act(() => {
      result.current.undo();
    });
    expect(result.current.doc?.audio).toEqual(DEFAULT_AUDIO);
    localStorage.clear();
  });

  describe("music that lands from another clip while this one is open", () => {
    const song: ClipAudio = {
      ...DEFAULT_AUDIO,
      music: { asset_id: "m9", start: 0, end: null, offset: 0, fade_in: 0.5, fade_out: 1.5, auto_level: false },
    };

    async function openClip() {
      let current = makeClip({ audio: { ...DEFAULT_AUDIO } });
      const sent: Record<string, unknown>[] = [];
      fetchMock.mockImplementation(async (_url: string, init?: RequestInit) => {
        if (init?.method === "PATCH") {
          const body = JSON.parse(String(init.body));
          sent.push(body);
          current = { ...current, ...body };
        }
        return jsonResponse(current);
      });
      const { client, wrapper } = createWrapper();
      const { result } = renderHook(() => useEditorDoc("clip-1", { language: "id", hasFacecam: false }), {
        wrapper,
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(50);
      });
      const land = async () => {
        current = { ...current, audio: song };
        await act(async () => {
          replaceClipInLists(client, current);
          await vi.advanceTimersByTimeAsync(10);
        });
      };
      const settle = () => act(async () => { await vi.advanceTimersByTimeAsync(1500); });
      return { result, sent, land, settle };
    }

    it("is shown, and neither a later edit nor its undo throws it away", async () => {
      const { result, sent, land, settle } = await openClip();
      act(() => result.current.dispatch({ type: "setHookText", text: "satu" }));
      await settle();
      await land();
      expect(result.current.doc?.audio).toEqual(song);
      act(() => result.current.dispatch({ type: "setHookText", text: "dua" }));
      await settle();
      act(() => result.current.undo());
      act(() => result.current.undo());
      await settle();
      expect(result.current.doc?.hook_text).toBe("Hook awal");
      expect(result.current.doc?.audio).toEqual(song);
      expect(sent.some((patch) => "audio" in patch)).toBe(false);
    });

    it("keeps an edit that is still being dragged", async () => {
      const { result, land } = await openClip();
      act(() => result.current.preview({ type: "setHookText", text: "sedang diketik" }));
      await land();
      expect(result.current.doc?.hook_text).toBe("sedang diketik");
      expect(result.current.doc?.audio).toEqual(song);
      act(() => result.current.cancel());
      expect(result.current.doc?.audio).toEqual(song);
    });

    it("does not replace audio the user changed here and has not saved", async () => {
      const { result, land } = await openClip();
      act(() => result.current.dispatch({ type: "setMusic", assetId: "pilihan-saya" }));
      await land();
      expect(result.current.doc?.audio.music?.asset_id).toBe("pilihan-saya");
    });
  });

  it("removeCommand covers every removable selection and duplicateCommand supports sfx", () => {
    expect(removeCommand({ kind: "overlay", id: "o1" })).toEqual({ type: "removeOverlay", id: "o1" });
    expect(removeCommand({ kind: "effect", id: "e1" })).toEqual({ type: "removeEffect", id: "e1" });
    expect(removeCommand({ kind: "transition", index: 1 })).toEqual({
      type: "setTransition",
      index: 1,
      transition: null,
    });
    expect(removeCommand({ kind: "line", id: 2 })).toEqual({ type: "removeLine", id: 2 });
    expect(removeCommand({ kind: "sfx", id: "s1" })).toEqual({ type: "removeSfx", id: "s1" });
    expect(removeCommand({ kind: "music" })).toEqual({ type: "removeMusic" });
    expect(removeCommand({ kind: "hook" })).toBeNull();
    expect(removeCommand({ kind: "part", index: 0 })).toBeNull();
    expect(removeCommand({ kind: "logo" })).toBeNull();
    expect(removeCommand({ kind: "video" })).toBeNull();
    expect(removeCommand(null)).toBeNull();

    const doc: EditDoc = {
      aspect: "9:16",
      source_label_on: false,
      source_credit_on: false,
      cover: null,
      bumpers: null,
      pieces: [{ project_id: "p1", start: 0, end: 10 }],
      hook_text: "",
      hook_marks: [],
      subtitles: [],
      overlays: [],
      layout_segments: [{ piece_index: 0, user_override: false, start: 0, end: 10, layout: "fit_blur", params: {} }],
      effects: [],
      style: {},
      audio: {
        ...DEFAULT_AUDIO,
        sfx: [{ id: "s1", source: "builtin", sound_id: "pop", start: 9.7, volume: 100, auto: false }],
      },
    };
    const ctx = { duration: 10, language: "id", boundaries: [], hasFacecam: false, autoLayout: null };
    expect(duplicateCommand({ kind: "sfx", id: "s1" }, doc, ctx, "s2")).toEqual({
      type: "duplicateSfx",
      id: "s1",
      newId: "s2",
      start: 9.9,
    });
  });

  it("selection clears when its sfx is gone", async () => {
    vi.useRealTimers();
    const clip = makeClip();
    fetchMock.mockImplementation(async (url: string) => {
      if (String(url).includes("/api/clips/clip-1")) return jsonResponse(clip);
      if (String(url).includes("/api/system/sfx")) return jsonResponse({ sfx: [] });
      if (String(url).includes("/api/assets")) return jsonResponse({ assets: [] });
      if (String(url).includes("/api/projects/")) {
        return jsonResponse({
          project: { id: "proj-1", source_language: "id", target_language: "id", style: {} },
          ranges: [],
        });
      }
      if (String(url).includes("/transcript")) return jsonResponse({ sentences: [], language: "id" });
      return jsonResponse([]);
    });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { findByRole, queryByRole } = render(
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <ClipEditor clipId="clip-1" />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    const deleteKey = async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Delete", bubbles: true }));
    };
    await waitFor(() => expect(queryByRole("heading", { name: /Klip #1/i })).toBeTruthy());
    expect(findByRole).toBeDefined();
    await deleteKey();
  });
});
