import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  readRememberedVolumes,
  REMEMBERED_VOLUMES_KEY,
  rememberVolume,
} from "../editor/audio/rememberedVolumes";
import { useRememberedVolumes } from "../editor/audio/useRememberedVolumes";
import type { EditAction } from "../editor/doc";
import type { UseEditorDocResult } from "../editor/useEditorDoc";

function makeEditor(overrides: Partial<UseEditorDocResult> = {}): UseEditorDocResult {
  return {
    clip: undefined,
    isLoading: false,
    isError: false,
    doc: null,
    docRevision: 0,
    ctx: { duration: 30, language: "id", boundaries: [], hasFacecam: false, autoLayout: null },
    locked: false,
    trimPending: false,
    piecesUnsaved: false,
    saveState: "saved",
    saveError: null,
    canUndo: false,
    canRedo: false,
    dispatch: vi.fn(),
    preview: vi.fn(),
    commit: vi.fn(),
    cancel: vi.fn(),
    undo: vi.fn(),
    redo: vi.fn(),
    trim: vi.fn(),
    flushNow: vi.fn(),
    retry: vi.fn(),
    revertToSaved: vi.fn(),
    isDirty: false,
    ...overrides,
  };
}

function setup(overrides: Partial<UseEditorDocResult> = {}) {
  const editor = makeEditor(overrides);
  const { result, rerender } = renderHook(() => useRememberedVolumes(editor));
  return { editor, result, rerender };
}

const slide = (target: "voice" | "music" | "sfx", value: number): EditAction => ({
  type: "setAudioVolume",
  target,
  value,
});

beforeEach(() => localStorage.clear());

describe("remembered volumes storage", () => {
  it("starts from the defaults and ignores broken or out-of-range data", () => {
    expect(readRememberedVolumes()).toEqual({ music: 20, sfx: 80 });
    localStorage.setItem(REMEMBERED_VOLUMES_KEY, "{rusak");
    expect(readRememberedVolumes()).toEqual({ music: 20, sfx: 80 });
    localStorage.setItem(REMEMBERED_VOLUMES_KEY, "null");
    expect(readRememberedVolumes()).toEqual({ music: 20, sfx: 80 });
    localStorage.setItem(REMEMBERED_VOLUMES_KEY, JSON.stringify({ music: 0, sfx: 140 }));
    expect(readRememberedVolumes()).toEqual({ music: 0, sfx: 80 });
  });

  it("keeps the other volume when one is remembered", () => {
    rememberVolume("music", 12);
    rememberVolume("sfx", 55);
    expect(readRememberedVolumes()).toEqual({ music: 12, sfx: 55 });
  });

  it("keeps working when the browser refuses storage", () => {
    const blocked = vi.spyOn(localStorage, "setItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    expect(() => rememberVolume("music", 12)).not.toThrow();
    expect(blocked).toHaveBeenCalledTimes(1);
    blocked.mockRestore();
  });
});

describe("useRememberedVolumes", () => {
  it("remembers a volume when the slider is released, not while it moves", () => {
    const { editor, result } = setup();
    act(() => result.current.preview(slide("music", 33)));
    expect(editor.preview).toHaveBeenCalledWith(slide("music", 33));
    expect(readRememberedVolumes().music).toBe(20);
    act(() => result.current.commit());
    expect(editor.commit).toHaveBeenCalledTimes(1);
    expect(readRememberedVolumes().music).toBe(33);
  });

  it("never remembers the voice volume", () => {
    const { result } = setup();
    act(() => result.current.preview(slide("voice", 50)));
    act(() => result.current.commit());
    expect(localStorage.getItem(REMEMBERED_VOLUMES_KEY)).toBeNull();
  });

  it.each(["undo", "redo", "cancel"] as const)("forgets a volume when %s comes before release", (step) => {
    const { editor, result } = setup();
    act(() => result.current.preview(slide("music", 33)));
    act(() => result.current[step]());
    act(() => result.current.commit());
    expect(editor[step]).toHaveBeenCalledTimes(1);
    expect(readRememberedVolumes().music).toBe(20);
  });

  it.each([{ locked: true }, { trimPending: true }])("ignores a volume the editor refuses: %o", (state) => {
    const { result } = setup(state);
    act(() => result.current.preview(slide("music", 33)));
    act(() => result.current.commit());
    expect(readRememberedVolumes().music).toBe(20);
  });

  it("adds the remembered volume to the actions that place sounds", () => {
    rememberVolume("music", 12);
    rememberVolume("sfx", 45);
    const { editor, result } = setup();
    const add: EditAction = { type: "addSfx", id: "a", source: "builtin", soundId: "pop", t: 1 };
    const auto: EditAction = { type: "replaceAutoSfx", items: [] };
    const other: EditAction = { type: "removeMusic" };
    act(() => {
      result.current.dispatch({ type: "setMusic", assetId: "m1" });
      result.current.dispatch(add);
      result.current.dispatch(auto);
      result.current.dispatch(other);
    });
    const sent = vi.mocked(editor.dispatch).mock.calls.map(([action]) => action);
    expect(sent[0]).toEqual({ type: "setMusic", assetId: "m1", volume: 12 });
    expect(sent[1]).toEqual({ ...add, busVolume: 45 });
    expect(sent[2]).toEqual({ ...auto, busVolume: 45 });
    expect(sent[3]).toBe(other);
  });

  it("keeps its functions the same between renders", () => {
    const { result, rerender } = setup();
    const { dispatch, preview, commit } = result.current;
    rerender();
    expect(result.current.dispatch).toBe(dispatch);
    expect(result.current.preview).toBe(preview);
    expect(result.current.commit).toBe(commit);
  });
});
