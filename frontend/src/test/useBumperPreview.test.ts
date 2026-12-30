import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BumperPosition, BumperSpec } from "../editor/bumper/bumperDoc";
import { useBumperPreview } from "../editor/bumper/useBumperPreview";
import { CARD, PREVIEW, VIDEO } from "./bumperHelpers";
import { errorResponse, jsonResponse } from "./coverHelpers";

interface Args { clipId: string; position: BumperPosition; bumper: BumperSpec | null; revision: string; enabled: boolean }
const START: Args = { clipId: "c1", position: "intro", bumper: CARD, revision: "r1", enabled: true };
const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
let asked: Array<{ path: string; text: string; answer: (response: Response) => Promise<void> }>;

beforeEach(() => {
  vi.useFakeTimers();
  asked = [];
  vi.stubGlobal("fetch", (path: string, init: RequestInit) =>
    new Promise<Response>((resolve) => {
      asked.push({ path, text: JSON.parse(String(init.body)).text, answer: (response) => act(async () => resolve(response)) });
    }));
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const start = () => renderHook((props: Args) => useBumperPreview(props), { initialProps: START });

describe("useBumperPreview", () => {
  it("asks 600 ms after the last change", async () => {
    const { rerender } = start();
    await wait(599);
    rerender({ ...START, bumper: { ...CARD, text: "Baru" } });
    await wait(599);
    expect(asked).toHaveLength(0);
    await wait(1);
    expect(asked.map(({ path, text }) => [path, text])).toEqual([["/api/clips/c1/bumpers/intro/preview", "Baru"]]);
  });

  it("keeps the old one until the new one is there, and drops an answer that is late", async () => {
    const { result, rerender } = start();
    await wait(600);
    await asked[0].answer(jsonResponse(PREVIEW));
    for (const text of ["Kedua", "Ketiga"]) {
      rerender({ ...START, bumper: { ...CARD, text } });
      await wait(600);
    }
    expect(result.current).toMatchObject({ preview: PREVIEW, loading: true });
    await asked[2].answer(jsonResponse({ ...PREVIEW, url: "/ketiga" }));
    await asked[1].answer(jsonResponse({ ...PREVIEW, url: "/kedua" }));
    expect(result.current).toMatchObject({ preview: { url: "/ketiga" }, loading: false });
  });

  it("does not show the intro in the place of the outro", async () => {
    const { result, rerender } = start();
    await wait(600);
    await asked[0].answer(jsonResponse(PREVIEW));
    rerender({ ...START, position: "outro" });
    expect(result.current.preview).toBeNull();
    await wait(600);
    expect(asked[1].path).toBe("/api/clips/c1/bumpers/outro/preview");
  });

  it("does not use the places of a card for the video that replaced it", async () => {
    const { result, rerender } = start();
    await wait(600);
    await asked[0].answer(jsonResponse(PREVIEW));
    rerender({ ...START, bumper: VIDEO });
    expect(result.current.preview).toBeNull();
  });

  it("can be tried again after an error", async () => {
    const { result } = start();
    await wait(600);
    await asked[0].answer(errorResponse("Tidak ada orang yang terlihat di gambar ini. Pilih gambar lain."));
    expect(result.current.error).toBe("Tidak ada orang yang terlihat di gambar ini. Pilih gambar lain.");
    act(() => result.current.retry());
    await wait(600);
    expect(asked).toHaveLength(2);
  });
});
