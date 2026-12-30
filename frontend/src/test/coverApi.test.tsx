import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  downloadCover,
  fetchCoverPreview,
  useCoverMaterials,
  useFrameAt,
  useStartCoverJob,
  type CoverMaterials,
} from "../api/cover";
import { ApiError } from "../api/client";
import { COVER, FRAME_BASE, advance, errorResponse, jsonResponse, materials } from "./coverHelpers";

const IDLE = materials();
const RUNNING = materials({ frames: { ...IDLE.frames, state: "running" } });

const fetchMock = vi.fn<typeof fetch>();
const calls = () => fetchMock.mock.calls.map(([path, init]) => `${init?.method ?? "GET"} ${String(path)}`);

let client: QueryClient;
const wrapper = ({ children }: { children: ReactNode }) => (
  <QueryClientProvider client={client}>{children}</QueryClientProvider>
);

beforeEach(() => {
  vi.useFakeTimers();
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  client.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("useCoverMaterials", () => {
  it("asks once while nothing runs, and not at all when it is not needed", async () => {
    fetchMock.mockImplementation(async () => jsonResponse(IDLE));
    renderHook(() => useCoverMaterials("other", false), { wrapper });
    const { result } = renderHook(() => useCoverMaterials("c1", true), { wrapper });
    await advance(10_000);
    expect(result.current.data).toEqual(IDLE);
    expect(calls()).toEqual(["GET /api/clips/c1/cover"]);
  });

  it.each(["idle", "failed"] as const)("polling stops when the work is %s", async (state) => {
    const answers: CoverMaterials[] = [RUNNING, RUNNING];
    fetchMock.mockImplementation(async () =>
      jsonResponse(answers.shift() ?? materials({ frames: { ...IDLE.frames, state } })));
    const { result } = renderHook(() => useCoverMaterials("c1", true), { wrapper });
    await advance(0);
    expect(calls()).toHaveLength(1);
    await advance(1000);
    expect(calls()).toHaveLength(2);
    await advance(1000);
    expect(result.current.data?.frames.state).toBe(state);
    await advance(20_000);
    expect(calls()).toHaveLength(3);
  });

  it("polling survives an error", async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse(RUNNING))
      .mockResolvedValueOnce(errorResponse("Server sibuk.", 500))
      .mockResolvedValueOnce(errorResponse("Server sibuk.", 500))
      .mockResolvedValue(jsonResponse(IDLE));
    const { result } = renderHook(() => useCoverMaterials("c1", true), { wrapper });
    await advance(1000);
    expect(result.current.isError).toBe(true);
    expect(result.current.data).toEqual(RUNNING);
    await advance(4900);
    expect(calls()).toHaveLength(2);
    await advance(5100);
    expect(result.current.isError).toBe(false);
    expect(result.current.data).toEqual(IDLE);
    await advance(20_000);
    expect(calls()).toHaveLength(4);
  });
});

describe("useStartCoverJob", () => {
  it("uses its own answer, never one that was asked for earlier", async () => {
    let answerOldPoll: (response: Response) => void = () => {};
    fetchMock.mockImplementation((_path, init) => {
      if (init?.method === "POST") return Promise.resolve(jsonResponse(RUNNING, 202));
      return new Promise((resolve) => (answerOldPoll = resolve));
    });
    const { result } = renderHook(
      () => ({ query: useCoverMaterials("c1", true), start: useStartCoverJob("c1") }),
      { wrapper },
    );
    await advance(0);
    act(() => result.current.start.mutate("frames"));
    await advance(0);
    expect(calls()).toEqual(["GET /api/clips/c1/cover", "POST /api/clips/c1/cover/frames"]);
    await act(async () => answerOldPoll(jsonResponse(IDLE)));
    expect(result.current.query.data).toEqual(RUNNING);
    await advance(1000);
    expect(calls()).toHaveLength(3);
  });

  it("starts one job after the other, so the newest answer stays", async () => {
    fetchMock.mockImplementation(async () => jsonResponse(RUNNING, 202));
    const { result } = renderHook(() => useStartCoverJob("c1"), { wrapper });
    act(() => {
      result.current.mutate("texts");
      result.current.mutate("image-prompt");
    });
    expect(calls()).toHaveLength(0);
    await advance(0);
    expect(calls()).toEqual(["POST /api/clips/c1/cover/texts", "POST /api/clips/c1/cover/image-prompt"]);
  });
});

describe("single requests", () => {
  it("useFrameAt sends the time of the playhead", async () => {
    fetchMock.mockResolvedValue(jsonResponse(FRAME_BASE));
    const { result } = renderHook(() => useFrameAt("c1"), { wrapper });
    act(() => result.current.mutate(3.5));
    await advance(0);
    expect(result.current.data).toEqual(FRAME_BASE);
    expect(calls()).toEqual(["POST /api/clips/c1/cover/frame"]);
    expect(fetchMock.mock.calls[0][1]?.body).toBe('{"at":3.5}');
  });

  it("fetchCoverPreview sends the whole cover and can be cancelled", async () => {
    const preview = {
      url: "/api/clips/c1/cover/preview/0", text_covers_face: false, x: 0.5, focus_y: 0.5, can_move_x: true, can_move_y: false,
    };
    fetchMock.mockResolvedValue(jsonResponse(preview));
    const { signal } = new AbortController();
    await expect(fetchCoverPreview("c1", COVER, signal)).resolves.toEqual(preview);
    expect(calls()).toEqual(["POST /api/clips/c1/cover/preview"]);
    expect(fetchMock.mock.calls[0][1]).toMatchObject({ body: JSON.stringify(COVER), signal });
  });
});

describe("downloadCover", () => {
  const click = vi.fn();
  const names: string[] = [];

  beforeEach(() => {
    names.length = 0;
    vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: vi.fn(() => "blob:cover"), revokeObjectURL: vi.fn() }));
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
      names.push(`${this.href} ${this.download}`);
      click();
    });
  });

  it.each([
    ['attachment; filename="1_c1_sampul.jpg"', "1_c1_sampul.jpg"],
    [null, "sampul.jpg"],
  ])("saves the picture; header %j", async (header, name) => {
    fetchMock.mockResolvedValue(
      new Response("jpeg", { headers: header === null ? {} : { "Content-Disposition": header } }));
    await downloadCover("c1");
    expect(calls()).toEqual(["GET /api/clips/c1/cover/image"]);
    expect(names).toEqual([`blob:cover ${name}`]);
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:cover");
  });

  it("tells what is wrong instead of saving an error", async () => {
    fetchMock.mockResolvedValue(errorResponse("Klip ini belum punya sampul."));
    await expect(downloadCover("c1")).rejects.toEqual(new ApiError("Klip ini belum punya sampul.", 409, "INVALID_STATE"));
    expect(names).toEqual([]);
  });
});
