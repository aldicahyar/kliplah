import { QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useClips } from "../api/clips";
import { ClipRow } from "../components/clipGroup/ClipRow";
import { ElsewhereLinks } from "../components/clipGroup/ElsewhereLinks";
import { VersionDeleteProvider } from "../components/clipGroup/VersionDeleteProvider";
import { NoticeProvider } from "../components/notice/NoticeProvider";
import { buildClipRows } from "../lib/clipGroups";
import { useClampPage } from "../lib/useClampPage";
import { useLocateHighlightPage } from "../lib/useHighlightScroll";
import { ReadyRenderPage } from "../pages/ReadyRenderPage";
import { RejectedPage } from "../pages/RejectedPage";
import { RenderedPage } from "../pages/RenderedPage";
import { ReviewQueuePage } from "../pages/ReviewQueuePage";
import { capsule } from "./noticeHarness";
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

const DEFAULT_QUEUE = {
  paused: false,
  queued_count: 0,
  running_count: 0,
  ready_count: 0,
  running_clip_id: null,
  avg_render_sec: null,
  sample_count: 0,
  fallback_min_sec: 14,
  fallback_max_sec: 70,
};

function stubCommonRoutes(
  onFetch: (url: string, init?: RequestInit) => Response | Promise<Response> | null,
) {
  const fetchMock = vi.fn((url: string, init?: RequestInit) => {
    const custom = onFetch(url, init);
    if (custom) return Promise.resolve(custom);
    if (url.startsWith("/api/system/health")) {
      return Promise.resolve(
        jsonResp({
          ffmpeg: true,
          ffmpeg_has_libass: true,
          ollama: true,
          ollama_model: true,
          whisper_model_cached: true,
          disk_free_gb: 20,
          data_dir: "tmp",
          db: true,
        }),
      );
    }
    if (url.startsWith("/api/system/render-queue")) return Promise.resolve(jsonResp(DEFAULT_QUEUE));
    if (url.startsWith("/api/system/platform-limits")) {
      return Promise.resolve(
        jsonResp({
          tiktok: { max_sec: 90, estimated: false, note: "" },
          reels: { max_sec: 90, estimated: false, note: "" },
          shorts: { max_sec: 90, estimated: false, note: "" },
        }),
      );
    }
    if (url.startsWith("/api/system/storage/summary")) {
      return Promise.resolve(jsonResp({ data_total_bytes: 0, disk_free_bytes: 1000, warnings: [] }));
    }
    if (url.startsWith("/api/projects/activity")) {
      return Promise.resolve(jsonResp({ processing: [], rendering: 0, queued: 0 }));
    }
    if (url.startsWith("/api/projects")) return Promise.resolve(jsonResp([]));
    return Promise.resolve(jsonResp(makeVersionListResponse([])));
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

function renderPage(ui: React.ReactElement, initialEntry = "/") {
  const qc = createTestQueryClient();
  return {
    qc,
    ...render(
      <QueryClientProvider client={qc}>
        <NoticeProvider>
          <VersionDeleteProvider>
            <MemoryRouter initialEntries={[initialEntry]}>
              <Routes>
                <Route path="*" element={ui} />
              </Routes>
            </MemoryRouter>
          </VersionDeleteProvider>
        </NoticeProvider>
      </QueryClientProvider>,
    ),
  };
}

describe("Task 4: ClipRow, VersionRow, ElsewhereLinks, and list pages", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("renders versions indented under their clip without a visible Versi label and omits duplicate hook", () => {
    const members = makeGroupMembers([
      { id: "p", aspect: "9:16", status: "ready" },
      { id: "w", aspect: "16:9", status: "ready" },
      { id: "s", aspect: "1:1", status: "ready" },
    ]);
    const p = makeVersionClip("p", "p", members, { aspect: "9:16", hook_text: "Hook sama" });
    const w = makeVersionClip("w", "p", members, { aspect: "16:9", hook_text: "Hook sama" });
    const s = makeVersionClip("s", "p", members, { aspect: "1:1", hook_text: "Hook beda" });
    const rows = buildClipRows([p, w, s]);

    renderWithVersionDelete(
      <MemoryRouter>
        {rows.map((row) => (
          <ClipRow
            key={row.clip.id}
            row={row}
            variant="compact"
            clip={row.clip}
            selected={false}
            onToggleSelect={vi.fn()}
          />
        ))}
      </MemoryRouter>,
    );

    const primaryArticle = document.getElementById("clip-p")!;
    const wideArticle = screen.getByRole("article", { name: "Versi 16:9" });
    const squareArticle = screen.getByRole("article", { name: "Versi 1:1" });

    expect(primaryArticle).toHaveTextContent("Hook sama");
    expect(wideArticle).not.toHaveTextContent("Hook sama");
    expect(wideArticle).not.toHaveTextContent(/versi/i);
    expect(wideArticle).not.toHaveTextContent("Alasan");
    expect(squareArticle).toHaveTextContent("Hook beda");
  });

  it("sends grouped=true on Review, Ready, and Rendered pages, and omits it on Rejected", async () => {
    const seen: string[] = [];
    stubCommonRoutes((url) => {
      if (url.startsWith("/api/clips?")) {
        seen.push(url);
        return jsonResp(makeVersionListResponse([]));
      }
      return null;
    });

    const pages: Array<[React.ReactElement, string]> = [
      [<ReviewQueuePage />, "/tinjau"],
      [<ReadyRenderPage />, "/siap-render"],
      [<RenderedPage />, "/selesai"],
      [<RejectedPage />, "/ditolak"],
    ];

    for (const [pageEl, path] of pages) {
      const { unmount } = renderPage(pageEl, path);
      await waitFor(() => expect(seen.some((u) => u.startsWith("/api/clips?"))).toBe(true));
      unmount();
    }

    expect(seen.some((u) => u.includes("status=proposed") && u.includes("grouped=true"))).toBe(true);
    expect(seen.some((u) => u.includes("status=ready%2Capproved") && u.includes("grouped=true"))).toBe(true);
    expect(seen.some((u) => u.includes("status=rendered") && u.includes("grouped=true"))).toBe(true);
    expect(seen.some((u) => u.includes("status=rejected") && !u.includes("grouped=true"))).toBe(true);
  });

  it("ReadyRenderPage shows Hapus for version, link instead of Tolak for primary with version elsewhere, and Tolak for solo", async () => {
    const membersSplit = makeGroupMembers([
      { id: "p-split", aspect: "9:16", status: "ready" },
      { id: "v-done", aspect: "16:9", status: "rendered" },
    ]);
    const membersHere = makeGroupMembers([
      { id: "p-here", aspect: "9:16", status: "ready" },
      { id: "v-here", aspect: "16:9", status: "ready" },
    ]);
    const pSplit = makeVersionClip("p-split", "p-split", membersSplit, { aspect: "9:16" });
    const vOrphan = makeVersionClip(
      "v-orphan",
      "p-other",
      makeGroupMembers([
        { id: "p-other", aspect: "9:16", status: "rendered" },
        { id: "v-orphan", aspect: "16:9", status: "ready" },
      ]),
      { aspect: "16:9", hook_text: "Judul versi lepas" },
    );
    const pHere = makeVersionClip("p-here", "p-here", membersHere, { aspect: "9:16" });
    const vHere = makeVersionClip("v-here", "p-here", membersHere, { aspect: "16:9" });
    const solo = makeVersionClip("solo", "solo", makeGroupMembers([{ id: "solo", aspect: "9:16" }]), {
      aspect: "9:16",
    });

    stubCommonRoutes((url) => {
      if (url.startsWith("/api/clips?")) {
        return jsonResp(makeVersionListResponse([pSplit, vOrphan, pHere, vHere, solo]));
      }
      return null;
    });

    renderPage(<ReadyRenderPage />, "/siap-render");
    await waitFor(() => expect(document.getElementById("clip-p-split")).toBeInTheDocument());

    const splitEl = document.getElementById("clip-p-split")!;
    expect(within(splitEl).queryByRole("button", { name: "Tolak" })).toBeNull();
    const link = within(splitEl).getByRole("link", { name: "1 versi di Selesai render" });
    expect(link).toHaveAttribute("href", "/selesai?highlight=v-done");

    const orphanEl = document.getElementById("clip-v-orphan")!;
    expect(within(orphanEl).getByText("Judul versi lepas")).toBeInTheDocument();
    expect(within(orphanEl).queryByRole("button", { name: "Tolak" })).toBeNull();
    expect(within(orphanEl).getByRole("button", { name: /Hapus versi 16:9/ })).toBeInTheDocument();

    const soloEl = document.getElementById("clip-solo")!;
    expect(within(soloEl).getByRole("button", { name: "Tolak" })).toBeInTheDocument();

    const verHereEl = screen.getByRole("article", { name: "Versi 16:9" });
    expect(within(verHereEl).getByRole("button", { name: /Render klip ini/ })).toBeInTheDocument();
    expect(within(verHereEl).getByRole("link", { name: "Sunting lanjutan" })).toBeInTheDocument();
    expect(within(verHereEl).getByRole("button", { name: /Hapus versi 16:9/ })).toBeInTheDocument();
  });

  it("RenderedPage shows Hapus only on versions (disabled while rendering) and hides duplicate caption text", async () => {
    const sharedCap = { tiktok: { title: "T", caption: "Caption sama", hashtags: ["#satu"] } };
    const members = makeGroupMembers([
      { id: "p", aspect: "9:16", status: "rendered" },
      { id: "v-done", aspect: "16:9", status: "rendered" },
      { id: "v-ren", aspect: "1:1", status: "rendering" },
    ]);
    const p = makeVersionClip("p", "p", members, { aspect: "9:16", status: "rendered", captions: sharedCap });
    const vDone = makeVersionClip("v-done", "p", members, {
      aspect: "16:9",
      status: "rendered",
      captions: sharedCap,
    });
    const vRen = makeVersionClip("v-ren", "p", members, { aspect: "1:1", status: "rendering" });
    const solo = makeVersionClip("solo", "solo", makeGroupMembers([{ id: "solo", aspect: "9:16", status: "rendered" }]), {
      status: "rendered",
    });

    stubCommonRoutes((url) => {
      if (url.startsWith("/api/clips?")) {
        return jsonResp(makeVersionListResponse([p, vDone, vRen, solo]));
      }
      return null;
    });

    renderPage(<RenderedPage />, "/selesai");
    await waitFor(() => expect(document.getElementById("clip-p")).toBeInTheDocument());

    expect(within(document.getElementById("clip-p")!).queryByRole("button", { name: /Hapus/ })).toBeNull();
    expect(within(document.getElementById("clip-solo")!).queryByRole("button", { name: /Hapus/ })).toBeNull();

    const vDoneEl = screen.getByRole("article", { name: "Versi 16:9" });
    expect(within(vDoneEl).getByRole("button", { name: /Hapus versi 16:9/ })).toBeEnabled();
    expect(within(vDoneEl).queryByText("Caption sama")).toBeNull();
    expect(within(vDoneEl).getByRole("button", { name: "Salin caption" })).toBeInTheDocument();

    const vRenEl = screen.getByRole("article", { name: "Versi 1:1" });
    expect(within(vRenEl).getByRole("button", { name: /Hapus versi 1:1/ })).toBeDisabled();
  });

  it("ReviewQueuePage handles X, bulk reject skipping groups, reject-below skipped count, J/K/A/H/C, and last version deleted", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const members = makeGroupMembers([
      { id: "p", aspect: "9:16", status: "proposed" },
      { id: "v", aspect: "16:9", status: "proposed" },
    ]);
    const p = makeVersionClip("p", "p", members, { aspect: "9:16", status: "proposed" });
    const v = makeVersionClip("v", "p", members, { aspect: "16:9", status: "proposed" });
    const s1 = makeVersionClip("s1", "s1", makeGroupMembers([{ id: "s1", aspect: "9:16", status: "proposed" }]), {
      status: "proposed",
    });
    const s2 = makeVersionClip("s2", "s2", makeGroupMembers([{ id: "s2", aspect: "9:16", status: "proposed" }]), {
      status: "proposed",
    });

    const bulkCalls: Array<{ ids: string[]; action: string }> = [];
    const rejectCalls: string[] = [];
    stubCommonRoutes((url, init) => {
      if (url === "/api/clips/bulk" && init?.method === "POST") {
        const body = JSON.parse(String(init.body)) as { ids: string[]; action: string };
        bulkCalls.push(body);
        return jsonResp({ ok: body.ids, errors: {} });
      }
      if (url.endsWith("/reject") && init?.method === "POST") {
        rejectCalls.push(url);
        return jsonResp(s1);
      }
      if (url === "/api/clips/reject-below" && init?.method === "POST") {
        return jsonResp({ rejected_count: 3, skipped_count: 2 });
      }
      if (url.endsWith("/cancel-render")) return jsonResp({ cancelled: false });
      if (init?.method === "DELETE") return emptyResp(204);
      if (url.startsWith("/api/clips?")) {
        return jsonResp(makeVersionListResponse([p, v, s1, s2]));
      }
      return null;
    });

    renderPage(<ReviewQueuePage />, "/tinjau");
    await waitFor(() => expect(document.getElementById("clip-p")).toBeInTheDocument());

    // X on primary with version explains why and sends no request
    fireEvent.keyDown(window, { key: "x" });
    expect(capsule()).toHaveTextContent("Klip ini masih punya versi 16:9. Hapus versinya dulu.");
    expect(rejectCalls).toEqual([]);

    // J moves to version row v; H expands v into full editor view
    fireEvent.keyDown(window, { key: "j" });
    expect(document.getElementById("clip-v")).toHaveAttribute("data-focused", "true");
    fireEvent.keyDown(window, { key: "h" });
    const hookInput = within(document.getElementById("clip-v")!).getByRole("textbox", {
      name: "Tulis hook sendiri",
    });
    fireEvent.keyDown(hookInput, { key: "Escape" });
    expect(screen.getByRole("article", { name: "Versi 16:9" })).toBeInTheDocument();

    // Select all 4 and bulk reject: skips p and v, sends only s1 and s2
    for (const cb of screen.getAllByRole("checkbox")) {
      fireEvent.click(cb);
    }
    const bulkBar = screen.getByRole("region", { name: "Aksi klip terpilih" });
    fireEvent.click(within(bulkBar).getByRole("button", { name: "Tolak" }));
    await waitFor(() => expect(bulkCalls.length).toBeGreaterThan(0));
    expect(bulkCalls[0]).toEqual({ ids: ["s1", "s2"], action: "reject" });
    expect(capsule()).toHaveTextContent("2 klip ditolak. 2 dilewati karena versi atau masih punya versi.");

    // p and v were skipped, so they remain checked; bulk reject again skips all and keeps selection
    const pCb = within(document.getElementById("clip-p")!).getByRole("checkbox");
    const vCb = within(document.getElementById("clip-v")!).getByRole("checkbox");
    expect(pCb).toBeChecked();
    expect(vCb).toBeChecked();
    fireEvent.click(within(screen.getByRole("region", { name: "Aksi klip terpilih" })).getByRole("button", { name: "Tolak" }));
    expect(capsule()).toHaveTextContent("2 klip dilewati karena versi atau masih punya versi.");
    expect(pCb).toBeChecked();
    expect(vCb).toBeChecked();

    // Reject below score reports skipped count
    fireEvent.click(screen.getByRole("button", { name: /Tolak semua di bawah skor/i }));
    fireEvent.click(screen.getByRole("button", { name: "Ya, tolak semua" }));
    await waitFor(() =>
      expect(capsule()).toHaveTextContent("3 klip di bawah skor 0 ditolak. 2 dilewati karena punya versi."),
    );

    // Deleting the sole version immediately reveals Tolak on the primary clip
    const delBtn = within(document.getElementById("clip-v")!).getByRole("button", { name: /Hapus versi 16:9/ });
    fireEvent(delBtn, new MouseEvent("pointerdown", { button: 0, bubbles: true, cancelable: true }));
    await act(async () => {
      vi.advanceTimersByTime(800);
    });
    await waitFor(() =>
      expect(within(document.getElementById("clip-p")!).getByRole("button", { name: "Tolak" })).toBeInTheDocument(),
    );
  });

  it("ReviewQueuePage: a deleted version is no longer counted as selected, and undo selects it again", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const members = makeGroupMembers([
      { id: "p", aspect: "9:16", status: "proposed" },
      { id: "v", aspect: "16:9", status: "proposed" },
    ]);
    const p = makeVersionClip("p", "p", members, { aspect: "9:16", status: "proposed" });
    const v = makeVersionClip("v", "p", members, { aspect: "16:9", status: "proposed" });
    stubCommonRoutes((url) => {
      if (url.endsWith("/cancel-render")) return jsonResp({ cancelled: false });
      if (url.startsWith("/api/clips?")) return jsonResp(makeVersionListResponse([p, v]));
      return null;
    });
    renderPage(<ReviewQueuePage />, "/tinjau");
    await waitFor(() => expect(document.getElementById("clip-v")).toBeInTheDocument());

    fireEvent.click(screen.getByRole("checkbox", { name: "Pilih versi 16:9" }));
    expect(screen.getByRole("region", { name: "Aksi klip terpilih" })).toHaveTextContent("1 dipilih");

    fireEvent.keyDown(screen.getByRole("button", { name: /Hapus versi 16:9/ }), { key: " ", code: "Space" });
    await act(async () => {
      vi.advanceTimersByTime(800);
    });
    await waitFor(() => expect(document.getElementById("clip-v")).toBeNull());
    expect(screen.queryByRole("region", { name: "Aksi klip terpilih" })).toBeNull();

    // Space is still held: it must not open the preview of the focused clip.
    fireEvent.keyDown(document.body, { key: " ", code: "Space", repeat: true });
    expect(document.querySelector('.clip-thumb-trigger[aria-expanded="true"]')).toBeNull();
    fireEvent.keyUp(document.body, { key: " ", code: "Space" });

    fireEvent.click(within(capsule()).getByRole("button", { name: "Urungkan" }));
    await waitFor(() => expect(document.getElementById("clip-v")).toBeInTheDocument());
    expect(screen.getByRole("region", { name: "Aksi klip terpilih" })).toHaveTextContent("1 dipilih");
  });

  it("a page emptied by a pending delete points to the other pages instead of claiming the list is empty", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const members = makeGroupMembers([
      { id: "p", aspect: "9:16", status: "rendered" },
      { id: "v", aspect: "16:9", status: "ready" },
    ]);
    const v = makeVersionClip("v", "p", members, { aspect: "16:9" });
    stubCommonRoutes((url) => {
      if (url.endsWith("/cancel-render")) return jsonResp({ cancelled: false });
      if (url.startsWith("/api/clips?")) {
        return jsonResp(makeVersionListResponse([v], { total: 21, total_pages: 2 }));
      }
      return null;
    });
    renderPage(<ReadyRenderPage />, "/siap-render");
    await waitFor(() => expect(document.getElementById("clip-v")).toBeInTheDocument());
    fireEvent.keyDown(screen.getByRole("button", { name: /Hapus versi 16:9/ }), { key: "Enter" });
    await act(async () => {
      vi.advanceTimersByTime(800);
    });
    fireEvent.keyUp(document.body, { key: "Enter" });
    await waitFor(() => expect(screen.getByText("HALAMAN INI KOSONG")).toBeInTheDocument());
    expect(screen.queryByText("BELUM ADA KLIP SIAP RENDER")).toBeNull();
  });

  it("ElsewhereLinks never links to the page that is already open", () => {
    const members = makeGroupMembers([
      { id: "p", aspect: "9:16", status: "rendered" },
      { id: "filtered", aspect: "16:9", status: "rendered" },
      { id: "ready", aspect: "1:1", status: "ready" },
    ]);
    const p = makeVersionClip("p", "p", members, { aspect: "9:16", status: "rendered" });
    render(
      <MemoryRouter initialEntries={["/selesai"]}>
        <ElsewhereLinks clip={p} items={[p]} />
      </MemoryRouter>,
    );
    expect(screen.getAllByRole("link").map((link) => link.textContent)).toEqual(["1 versi di Siap render"]);
  });

  it("useClips does not re-render its page for a refetch that brings nothing new", async () => {
    stubCommonRoutes(() => null);
    const qc = createTestQueryClient();
    let renderCount = 0;
    function Probe() {
      renderCount += 1;
      const { data } = useClips({ status: "ready" });
      return <p>{data ? "termuat" : "memuat"}</p>;
    }
    renderWithVersionDelete(<Probe />, { queryClient: qc });
    await screen.findByText("termuat");
    const before = renderCount;
    await act(async () => {
      await qc.refetchQueries({ queryKey: ["clips"] });
      // React Query hands updates to React in a later task.
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(renderCount).toBe(before);
  });

  it("useClampPage returns to the last existing page and useLocateHighlightPage uses totalPages", async () => {
    const setPage = vi.fn();
    function ClampHarness({ page, totalPages }: { page: number; totalPages: number | undefined }) {
      useClampPage(page, totalPages, setPage);
      return null;
    }
    const { rerender } = render(<ClampHarness page={3} totalPages={2} />);
    expect(setPage).toHaveBeenCalledWith(2);
    setPage.mockClear();
    rerender(<ClampHarness page={2} totalPages={0} />);
    expect(setPage).toHaveBeenCalledWith(1);

    const fetchMock = vi.fn((_input: RequestInfo | URL) =>
      Promise.resolve(
        jsonResp(
          makeVersionListResponse([makeVersionClip("target", "target", makeGroupMembers([{ id: "target", aspect: "9:16" }]))], {
            page: 2,
            total: 5,
            total_pages: 2,
          }),
        ),
      ),
    );
    vi.stubGlobal("fetch", fetchMock);
    const onLocated = vi.fn();
    function LocateHarness() {
      useLocateHighlightPage({
        highlightId: "target",
        items: [{ id: "a" }, { id: "b" }, { id: "c" }, { id: "d" }],
        page: 1,
        pageSize: 2,
        totalPages: 2,
        isLoading: false,
        queryParams: { status: "ready", grouped: true },
        setPage: onLocated,
      });
      return null;
    }
    render(<LocateHarness />);
    await waitFor(() => expect(onLocated).toHaveBeenCalledWith(2));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0][0])).toContain("grouped=true");
    expect(String(fetchMock.mock.calls[0][0])).toContain("page=2");
  });
});
