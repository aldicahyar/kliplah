import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CoverPreview } from "../api/cover";
import type { CoverSpec } from "../editor/cover/coverDoc";
import { useCoverPreview } from "../editor/cover/useCoverPreview";
import { COVER, PREVIEW, errorResponse, jsonResponse } from "./coverHelpers";

interface Question {
  path: string;
  cover: CoverSpec;
  signal: AbortSignal | null | undefined;
  answer: (response: Response) => Promise<void>;
}

const START = { clipId: "c1", cover: COVER as CoverSpec | null, revision: "r1", enabled: true };
const named = (text: string): CoverSpec => ({ ...COVER, text });
const picture = (name: string): CoverPreview => ({ ...PREVIEW, url: `/${name}` });
const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

let asked: Question[];

beforeEach(() => {
  vi.useFakeTimers();
  asked = [];
  vi.stubGlobal("fetch", (path: string, init: RequestInit) =>
    new Promise<Response>((resolve) => {
      asked.push({
        path,
        cover: JSON.parse(String(init.body)),
        signal: init.signal,
        answer: (response) => act(async () => resolve(response)),
      });
    }));
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const start = (changes: Partial<typeof START> = {}) =>
  renderHook((props: typeof START) => useCoverPreview(props), { initialProps: { ...START, ...changes } });

describe("useCoverPreview", () => {
  it("asks once, 400 ms after the last change, for what is chosen by then", async () => {
    const { result, rerender } = start();
    for (const text of ["P", "PI", "PIK", "PIKI", "PIKIR"]) {
      await wait(100);
      rerender({ ...START, cover: named(text) });
    }
    expect(result.current).toMatchObject({ preview: null, loading: true, error: null });
    await wait(399);
    expect(asked).toHaveLength(0);
    await wait(1);
    expect(asked.map(({ path, cover }) => [path, cover.text])).toEqual([["/api/clips/c1/cover/preview", "PIKIR"]]);
    await asked[0].answer(jsonResponse(picture("a")));
    expect(result.current).toMatchObject({ preview: picture("a"), loading: false });
  });

  it("the same cover coming back from a save does not start over", async () => {
    const { result, rerender } = start();
    await wait(300);
    rerender({ ...START, cover: structuredClone(COVER) });
    await wait(100);
    expect(asked).toHaveLength(1);
    rerender({ ...START, cover: structuredClone(COVER) });
    await asked[0].answer(jsonResponse(picture("a")));
    expect(result.current).toMatchObject({ preview: picture("a"), loading: false });
  });

  it("asks again when something outside the cover changed", async () => {
    const { result, rerender } = start();
    await wait(400);
    await asked[0].answer(jsonResponse(picture("a")));
    rerender({ ...START, revision: "r2" });
    expect(result.current).toMatchObject({ preview: picture("a"), loading: true });
    await wait(400);
    expect(asked).toHaveLength(2);
  });

  it("does not ask without a cover, or when it is not shown", async () => {
    start({ cover: null });
    start({ enabled: false });
    await wait(1000);
    expect(asked).toHaveLength(0);
  });

  it("a late answer never replaces a newer cover", async () => {
    const { result, rerender } = start({ cover: named("LAMA") });
    await wait(400);
    rerender({ ...START, cover: named("BARU") });
    expect(asked[0].signal?.aborted).toBe(true);
    await wait(400);
    await asked[1].answer(jsonResponse(picture("baru")));
    await asked[0].answer(jsonResponse(picture("lama")));
    expect(result.current).toMatchObject({ preview: picture("baru"), loading: false, error: null });
  });

  it("keeps the old picture next to an error until something changes or it is tried again", async () => {
    const { result, rerender } = start();
    await wait(400);
    await asked[0].answer(jsonResponse(picture("a")));
    rerender({ ...START, cover: named("X") });
    await wait(400);
    await asked[1].answer(errorResponse("Sampul gagal disusun.", 500));
    expect(result.current).toMatchObject({ preview: picture("a"), loading: false, error: "Sampul gagal disusun." });
    act(() => result.current.retry());
    expect(result.current).toMatchObject({ loading: true, error: null });
    await wait(400);
    await asked[2].answer(errorResponse("Sampul gagal disusun.", 500));
    rerender({ ...START, cover: named("Y") });
    expect(result.current).toMatchObject({ loading: true, error: null });
  });

  it.each([
    ["another clip", { clipId: "c2" }],
    ["no cover", { cover: null }],
    ["a cover whose frame is gone", { enabled: false }],
  ])("shows no old picture for %s", async (_name, changes) => {
    const { result, rerender } = start();
    await wait(400);
    await asked[0].answer(jsonResponse(picture("a")));
    rerender({ ...START, ...changes });
    expect(result.current.preview).toBeNull();
    expect(result.current.loading).toBe("clipId" in changes);
  });
});
