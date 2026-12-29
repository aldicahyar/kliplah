import { act, fireEvent, screen, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useNavigate } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  bulkClips,
  CLIP_KEYS,
  duplicateClip,
  patchClip,
  readyClip,
  regenerateMaterials,
  rejectBelow,
  rejectClip,
  renderClip,
  restoreClip,
  saveClipAsTemplate,
  updateClipCaptions,
  updateClipHook,
  updateClipPieces,
  updatePlatformUpload,
  useClips,
  useUpdateClipLayout,
  type ClipCrossItem,
} from "../api/clips";
import { useVersionDelete } from "../components/clipGroup/VersionDeleteProvider";
import { useNotice } from "../components/notice/NoticeProvider";
import { DEFAULT_AUDIO } from "../editor/audio/clipAudio";
import { capsule, queryCapsule } from "./noticeHarness";
import {
  createTestQueryClient,
  makeGroupMembers,
  makeVersionClip,
  makeVersionListResponse,
  renderWithVersionDelete,
} from "./versionHarness";

function jsonResp(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function emptyResp(status = 204) {
  return new Response(null, { status });
}

interface HarnessProps {
  versions: ClipCrossItem[];
}

function TestControls({ versions }: HarnessProps) {
  const { hiddenIds, requestDelete, error, clearError } = useVersionDelete();
  const { pushNotice } = useNotice();
  const navigate = useNavigate();
  const clipsQuery = useClips({ status: "ready", grouped: true });

  return (
    <div>
      <div data-testid="hidden">{Array.from(hiddenIds).join(",")}</div>
      <div data-testid="list-ids">{(clipsQuery.data?.items ?? []).map((c) => c.id).join(",")}</div>
      <div data-testid="error">{error ?? ""}</div>
      <button type="button" onClick={clearError}>
        Tutup galat
      </button>
      {versions.map((v) => (
        <button key={v.id} type="button" onClick={() => void requestDelete(v)}>
          {`Hapus ${v.id}`}
        </button>
      ))}
      <button type="button" onClick={() => pushNotice({ message: "Pesan lain" })}>
        Pesan lain
      </button>
      <button type="button" onClick={() => navigate("/tinjau")}>
        Ke tinjau
      </button>
      <button type="button" onClick={() => void rejectClip("prim")}>
        Tolak utama
      </button>
    </div>
  );
}

function renderHarness(
  versions: ClipCrossItem[],
  options?: { strict?: boolean; queryClient?: ReturnType<typeof createTestQueryClient> },
) {
  return renderWithVersionDelete(
    <MemoryRouter initialEntries={["/siap-render"]}>
      <Routes>
        <Route path="/siap-render" element={<TestControls versions={versions} />} />
        <Route path="/tinjau" element={<TestControls versions={versions} />} />
      </Routes>
    </MemoryRouter>,
    options,
  );
}

describe("components/clipGroup/VersionDeleteProvider", () => {
  const members = makeGroupMembers([
    { id: "prim", aspect: "9:16" },
    { id: "v1", aspect: "16:9" },
    { id: "v2", aspect: "1:1" },
  ]);
  const v1 = makeVersionClip("v1", "prim", members, { aspect: "16:9" });
  const v2 = makeVersionClip("v2", "prim", members, { aspect: "1:1" });
  const prim = makeVersionClip("prim", "prim", members, { aspect: "9:16" });

  let calls: Array<{ method: string; url: string; keepalive?: boolean }>;
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.useFakeTimers();
    calls = [];
    fetchMock = vi.fn((url: string, init?: RequestInit) => {
      const method = (init?.method ?? "GET").toUpperCase();
      calls.push({ method, url, keepalive: init?.keepalive });
      if (url.endsWith("/cancel-render")) return Promise.resolve(jsonResp({ cancelled: false }));
      if (method === "DELETE") return Promise.resolve(emptyResp(204));
      if (url.startsWith("/api/clips?")) return Promise.resolve(jsonResp(makeVersionListResponse([prim, v1, v2])));
      return Promise.resolve(jsonResp({ ok: ["prim"], errors: {}, id: "prim", group: prim.group }));
    });
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("cancels the queued render first, hides the row, and sends nothing for 6 s", async () => {
    renderHarness([v1]);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Hapus v1" }));
    });
    expect(calls.map((c) => `${c.method} ${c.url}`)).toContain("POST /api/clips/v1/cancel-render");
    expect(calls.some((c) => c.method === "DELETE")).toBe(false);
    expect(screen.getByTestId("hidden")).toHaveTextContent("v1");
    expect(capsule()).toHaveTextContent("Versi 16:9 dihapus");

    await act(async () => {
      vi.advanceTimersByTime(5999);
    });
    expect(calls.some((c) => c.method === "DELETE")).toBe(false);

    await act(async () => {
      vi.advanceTimersByTime(1);
    });
    expect(calls.filter((c) => c.method === "DELETE")).toHaveLength(1);
    expect(calls.find((c) => c.method === "DELETE")?.keepalive).toBe(true);
  });

  it("undo restores the version without any request", async () => {
    renderHarness([v1]);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Hapus v1" }));
    });
    await act(async () => {
      fireEvent.click(within(capsule()).getByRole("button", { name: "Urungkan" }));
    });
    await act(async () => {
      vi.advanceTimersByTime(60_000);
    });
    expect(calls.some((c) => c.method === "DELETE")).toBe(false);
    expect(screen.getByTestId("hidden")).toHaveTextContent("");
  });

  it("hovering the capsule holds the delete back", async () => {
    renderHarness([v1]);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Hapus v1" }));
    });
    await act(async () => {
      vi.advanceTimersByTime(5000);
    });
    fireEvent.mouseEnter(capsule());
    await act(async () => {
      vi.advanceTimersByTime(30_000);
    });
    expect(calls.some((c) => c.method === "DELETE")).toBe(false);
    fireEvent.mouseLeave(capsule());
    await act(async () => {
      vi.advanceTimersByTime(1000);
    });
    expect(calls.filter((c) => c.method === "DELETE")).toHaveLength(1);
  });

  it("formats rendered and cancelled capsule messages accurately", async () => {
    fetchMock.mockImplementationOnce(() => Promise.resolve(jsonResp(makeVersionListResponse([prim, v1]))));
    fetchMock.mockImplementation((url: string, init?: RequestInit) => {
      const method = (init?.method ?? "GET").toUpperCase();
      calls.push({ method, url });
      if (url.endsWith("/cancel-render")) return Promise.resolve(jsonResp({ cancelled: true }));
      if (method === "DELETE") return Promise.resolve(emptyResp(204));
      return Promise.resolve(jsonResp(makeVersionListResponse([prim, v1])));
    });
    const renderedVersion = makeVersionClip("v1", "prim", members, {
      aspect: "16:9",
      output_path: "clips/v1/final.mp4",
    });
    renderHarness([renderedVersion]);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Hapus v1" }));
    });
    expect(capsule()).toHaveTextContent(
      "Versi 16:9 dan berkas hasil rendernya dihapus. Antrean rendernya dibatalkan.",
    );
  });

  it("a running render stops the delete", async () => {
    fetchMock.mockImplementation((url: string, init?: RequestInit) => {
      const method = (init?.method ?? "GET").toUpperCase();
      calls.push({ method, url });
      if (url.endsWith("/cancel-render")) {
        return Promise.resolve(
          jsonResp(
            {
              error: {
                code: "INVALID_STATE",
                message: "Versi ini sedang dirender. Tunggu sampai selesai, lalu hapus lagi.",
              },
            },
            409,
          ),
        );
      }
      return Promise.resolve(jsonResp(makeVersionListResponse([prim, v1])));
    });
    renderHarness([v1]);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Hapus v1" }));
    });
    expect(queryCapsule()).toBeNull();
    expect(screen.getByTestId("hidden")).toHaveTextContent("");
    expect(screen.getByTestId("error")).toHaveTextContent(
      "Versi ini sedang dirender. Tunggu sampai selesai, lalu hapus lagi.",
    );
  });

  it("any other notice finishes the delete and a second delete finishes the first one first", async () => {
    renderHarness([v1, v2]);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Hapus v1" }));
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Pesan lain" }));
    });
    expect(calls.filter((c) => c.method === "DELETE").map((c) => c.url)).toEqual(["/api/clips/v1"]);

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Hapus v2" }));
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Hapus v1" }));
    });
    const order = calls
      .filter((c) => c.url.includes("/v2") || c.url.includes("/v1"))
      .map((c) => `${c.method} ${c.url}`);
    expect(order.indexOf("DELETE /api/clips/v2")).toBeLessThan(
      order.lastIndexOf("POST /api/clips/v1/cancel-render"),
    );
  });

  it("a clip write waits for the pending delete", async () => {
    let finishDelete: (r: Response) => void = () => undefined;
    const events: string[] = [];
    fetchMock.mockImplementation((url: string, init?: RequestInit) => {
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.endsWith("/cancel-render")) return Promise.resolve(jsonResp({ cancelled: false }));
      if (method === "DELETE") {
        events.push("delete:start");
        return new Promise<Response>((resolve) => {
          finishDelete = (r) => {
            events.push("delete:end");
            resolve(r);
          };
        });
      }
      if (url.endsWith("/reject")) {
        events.push("reject:start");
        return Promise.resolve(jsonResp({ id: "prim", group: prim.group }));
      }
      return Promise.resolve(jsonResp(makeVersionListResponse([prim, v1])));
    });

    renderHarness([v1]);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Hapus v1" }));
    });
    let rejectPromise: Promise<unknown> | undefined;
    act(() => {
      rejectPromise = rejectClip("prim");
    });
    expect(events).toEqual(["delete:start"]);
    await act(async () => {
      finishDelete(emptyResp(204));
      await rejectPromise;
    });
    expect(events).toEqual(["delete:start", "delete:end", "reject:start"]);
  });

  const nonGetCalls: Array<[string, () => Promise<unknown>]> = [
    ["patchClip", () => patchClip("prim", { hook_text: "x" })],
    ["saveClipAsTemplate", () => saveClipAsTemplate("prim", "T")],
    ["readyClip", () => readyClip("prim")],
    ["rejectClip", () => rejectClip("prim")],
    ["restoreClip", () => restoreClip("prim")],
    ["renderClip", () => renderClip("prim")],
    ["duplicateClip", () => duplicateClip("prim", "4:5")],
    ["bulkClips", () => bulkClips(["prim"], "ready")],
    ["rejectBelow", () => rejectBelow(50)],
    ["updateClipHook", () => updateClipHook("prim", "x")],
    ["updateClipPieces", () => updateClipPieces("prim", [{ project_id: "p", start: 0, end: 5 }])],
    ["updateClipCaptions", () => updateClipCaptions("prim", { tiktok: { title: "t" } })],
    ["regenerateMaterials", () => regenerateMaterials("prim")],
    ["updatePlatformUpload", () => updatePlatformUpload("prim", "tiktok", true)],
  ];

  it.each(nonGetCalls)("gate holds %s until pending delete settles", async (_name, invoke) => {
    let finishDelete: () => void = () => undefined;
    const seq: string[] = [];
    fetchMock.mockImplementation((url: string, init?: RequestInit) => {
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.endsWith("/cancel-render")) return Promise.resolve(jsonResp({ cancelled: false }));
      if (method === "DELETE") {
        seq.push("DELETE");
        return new Promise<Response>((resolve) => {
          finishDelete = () => {
            seq.push("DELETE_DONE");
            resolve(emptyResp(204));
          };
        });
      }
      if (url.startsWith("/api/clips?")) return Promise.resolve(jsonResp(makeVersionListResponse([prim, v1])));
      seq.push(`WRITE ${method} ${url}`);
      return Promise.resolve(jsonResp({ ok: [], errors: {} }));
    });
    renderHarness([v1]);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Hapus v1" }));
    });
    let writeDone!: Promise<unknown>;
    act(() => {
      writeDone = invoke();
    });
    expect(seq).toEqual(["DELETE"]);
    await act(async () => {
      finishDelete();
      await writeDone;
    });
    expect(seq[0]).toBe("DELETE");
    expect(seq[1]).toBe("DELETE_DONE");
    expect(seq[2]).toMatch(/^WRITE /);
  });

  it("gate holds useUpdateClipLayout until pending delete settles", async () => {
    function LayoutProbe() {
      const layout = useUpdateClipLayout();
      const { requestDelete } = useVersionDelete();
      return (
        <>
          <button type="button" onClick={() => void requestDelete(v1)}>
            Del
          </button>
          <button
            type="button"
            onClick={() => void layout.mutateAsync({ clipId: "prim", layoutSegments: [] })}
          >
            Layout
          </button>
        </>
      );
    }
    let finishDelete: () => void = () => undefined;
    const seq: string[] = [];
    fetchMock.mockImplementation((url: string, init?: RequestInit) => {
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.endsWith("/cancel-render")) return Promise.resolve(jsonResp({ cancelled: false }));
      if (method === "DELETE") {
        seq.push("DELETE");
        return new Promise<Response>((resolve) => {
          finishDelete = () => {
            seq.push("DELETE_DONE");
            resolve(emptyResp(204));
          };
        });
      }
      seq.push(`LAYOUT ${method}`);
      return Promise.resolve(jsonResp(prim));
    });
    renderWithVersionDelete(<LayoutProbe />);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Del" }));
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Layout" }));
    });
    expect(seq).toEqual(["DELETE"]);
    await act(async () => {
      finishDelete();
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(seq).toEqual(["DELETE", "DELETE_DONE", "LAYOUT PATCH"]);
  });

  it("a clip write is sent at once when nothing is pending", () => {
    renderHarness([v1]);
    void patchClip("prim", { audio: DEFAULT_AUDIO });
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/clips/prim",
      expect.objectContaining({ method: "PATCH" }),
    );
  });

  it("a failed delete still lets the other action through", async () => {
    fetchMock.mockImplementation((url: string, init?: RequestInit) => {
      const method = (init?.method ?? "GET").toUpperCase();
      calls.push({ method, url });
      if (url.endsWith("/cancel-render")) return Promise.resolve(jsonResp({ cancelled: false }));
      if (method === "DELETE") {
        return Promise.resolve(
          jsonResp({ error: { code: "INVALID_STATE", message: "Gagal hapus" } }, 409),
        );
      }
      if (url.startsWith("/api/clips?")) {
        return Promise.resolve(jsonResp(makeVersionListResponse([prim, v1, v2])));
      }
      return Promise.resolve(jsonResp(prim));
    });
    renderHarness([v1]);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Hapus v1" }));
    });
    await act(async () => {
      await rejectClip("prim");
    });
    expect(calls.some((c) => c.url === "/api/clips/prim/reject")).toBe(true);
    expect(screen.getByTestId("error")).toHaveTextContent("Gagal hapus");
  });

  it("closing the tab sends the delete at once", async () => {
    renderHarness([v1]);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Hapus v1" }));
    });
    window.dispatchEvent(new Event("pagehide"));
    const deletes = calls.filter((c) => c.method === "DELETE");
    expect(deletes).toHaveLength(1);
    expect(deletes[0].keepalive).toBe(true);
    await act(async () => {
      vi.advanceTimersByTime(6000);
    });
    expect(calls.filter((c) => c.method === "DELETE")).toHaveLength(1);
  });

  it("moving to another page keeps it pending", async () => {
    renderHarness([v1]);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Hapus v1" }));
    });
    fireEvent.click(screen.getByRole("button", { name: "Ke tinjau" }));
    expect(calls.some((c) => c.method === "DELETE")).toBe(false);
    expect(capsule()).toHaveTextContent("Versi 16:9 dihapus");
    expect(screen.getByTestId("hidden")).toHaveTextContent("v1");
    await act(async () => {
      fireEvent.click(within(capsule()).getByRole("button", { name: "Urungkan" }));
    });
    expect(screen.getByTestId("hidden")).toHaveTextContent("");
  });

  it("a reload in the middle does not bring it back", async () => {
    const qc = createTestQueryClient();
    renderHarness([v1], { queryClient: qc });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Hapus v1" }));
    });
    await act(async () => {
      await qc.invalidateQueries({ queryKey: CLIP_KEYS.all });
    });
    expect(screen.getByTestId("list-ids")).toHaveTextContent("prim,v2");
    expect(screen.getByTestId("list-ids")).not.toHaveTextContent("v1");
  });

  it("a late list response does not bring it back", async () => {
    let resolveLateList: (r: Response) => void = () => undefined;
    let firstList = true;
    fetchMock.mockImplementation((url: string, init?: RequestInit) => {
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.endsWith("/cancel-render")) return Promise.resolve(jsonResp({ cancelled: false }));
      if (method === "DELETE") return Promise.resolve(emptyResp(204));
      if (url.startsWith("/api/clips?") && firstList) {
        firstList = false;
        return new Promise<Response>((resolve) => {
          resolveLateList = resolve;
        });
      }
      return Promise.resolve(jsonResp(makeVersionListResponse([prim, v2])));
    });
    renderHarness([v1]);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Hapus v1" }));
    });
    await act(async () => {
      vi.advanceTimersByTime(6000);
    });
    await act(async () => {
      resolveLateList(jsonResp(makeVersionListResponse([prim, v1, v2])));
      await Promise.resolve();
      await Promise.resolve();
    });
    await act(async () => {
      vi.advanceTimersByTime(0);
    });
    expect(screen.getByTestId("list-ids")).toHaveTextContent("prim,v2");
    expect(screen.getByTestId("list-ids")).not.toHaveTextContent("v1");
  });

  it("a refused delete brings the version back and shows the error on the page; NOT_FOUND counts as success", async () => {
    fetchMock.mockImplementation((url: string, init?: RequestInit) => {
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.endsWith("/cancel-render")) return Promise.resolve(jsonResp({ cancelled: false }));
      if (method === "DELETE" && url.endsWith("/v1")) {
        return Promise.resolve(
          jsonResp({ error: { code: "INVALID_STATE", message: "Versi ini sedang dirender." } }, 409),
        );
      }
      if (method === "DELETE" && url.endsWith("/v2")) {
        return Promise.resolve(jsonResp({ error: { code: "NOT_FOUND", message: "Tidak ada." } }, 404));
      }
      return Promise.resolve(jsonResp(makeVersionListResponse([prim, v1, v2])));
    });

    renderHarness([v1, v2], { strict: true });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Hapus v1" }));
    });
    await act(async () => {
      vi.advanceTimersByTime(6000);
    });
    expect(screen.getByTestId("hidden")).toHaveTextContent("");
    expect(screen.getByTestId("error")).toHaveTextContent("Versi ini sedang dirender.");
    await act(async () => {
      vi.advanceTimersByTime(10_000);
    });
    expect(screen.getByTestId("error")).toHaveTextContent("Versi ini sedang dirender.");

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Hapus v2" }));
    });
    await act(async () => {
      vi.advanceTimersByTime(6000);
    });
    expect(screen.getByTestId("hidden")).toHaveTextContent("v2");
    expect(screen.getByTestId("error")).toHaveTextContent("");
  });
});
