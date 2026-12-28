import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { StorageSection } from "../components/StorageSection";
import { StoragePage } from "../pages/StoragePage";
import { NoticeProvider } from "../components/notice/NoticeProvider";
import { capsule, queryCapsule } from "./noticeHarness";

const GB = 1024 ** 3;
const MB = 1024 ** 2;

function usage(total: number, source = 0, proxy = 0, audio = 0) {
  return { source, proxy, audio, clips: total - source - proxy - audio, other: 0, total };
}

function project(id: string, title: string, status: string, total: number, extra: Record<string, unknown> = {}) {
  return {
    id,
    title,
    status,
    source_type: "youtube",
    youtube_url: `https://www.youtube.com/watch?v=${id}`,
    original_filename: null,
    usage: usage(total),
    last_used_at: "2026-12-01T10:00:00Z",
    clip_counts: {},
    clip_scores: [],
    unrendered_count: 0,
    archive_note: null,
    ...extra,
  };
}

const BIG = project("p-big", "Podcast panjang", "ready", 881 * MB, {
  usage: usage(881 * MB, 700 * MB, 100 * MB, 50 * MB),
  last_used_at: "2026-11-01T10:00:00Z",
  clip_counts: { proposed: 2, approved: 1, rendered: 1 },
  clip_scores: [
    { status: "proposed", score: 81 },
    { status: "approved", score: 70 },
    { status: "proposed", score: 55 },
    { status: "rendered", score: 60 },
  ],
  unrendered_count: 3,
});
const MID = project("p-mid", "Wawancara", "cancelled", 429 * MB, {
  usage: usage(429 * MB, 328 * MB),
  last_used_at: "2026-12-03T10:00:00Z",
});
const ARCH = project("p-arch", "Hearts2Hearts", "archived", 10 * MB, {
  usage: { source: 0, proxy: 0, audio: 0, clips: 0, other: 10 * MB, total: 10 * MB },
  last_used_at: "2026-10-01T10:00:00Z",
  clip_counts: { rejected: 3 },
  clip_scores: [
    { status: "rejected", score: 20 },
    { status: "rejected", score: 31 },
    { status: "rejected", score: 15 },
  ],
  archive_note: {
    archived_at: "2026-12-04T07:47:51Z",
    freed_bytes: 873 * MB,
    deleted: { source: 800 * MB, proxy: 50 * MB, audio: 23 * MB, upload: 0 },
    clip_counts: { rejected: 3 },
  },
});
const UPLOAD = project("p-up", "Rekaman lokal", "ready", 200 * MB, {
  source_type: "upload",
  youtube_url: null,
  original_filename: "rekaman.mp4",
  usage: usage(200 * MB, 150 * MB),
  unrendered_count: 1,
  clip_scores: [{ status: "proposed", score: 60 }],
  clip_counts: { proposed: 1 },
});
const SMALL = project("p-small", "Klip kecil", "ready", 5 * MB, { last_used_at: "2026-12-04T09:00:00Z" });

const REPORT = {
  data_total_bytes: Math.round(2.3 * GB),
  models: { ollama: Math.round(2.4 * GB), whisper: 464 * MB, face: 4 * MB },
  disk_free_bytes: 117 * GB,
  disk_total_bytes: 476 * GB,
  projects: [BIG, MID, UPLOAD, ARCH, SMALL],
  orphans: [
    { path_name: "projects/W_-dyVlXbLA", kind: "projects", bytes: 327 * MB, modified_at: "2026-11-27T08:58:00Z" },
    { path_name: "projects/1b532e65", kind: "projects", bytes: 81 * MB, modified_at: "2026-12-04T13:03:00Z" },
  ],
  limits: { data_max_gb: 20, disk_min_free_gb: 20, archive_after_days: 14 },
  warnings: [],
  archive_suggestions: ["p-big"],
};

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } });
}

type Call = { url: string; method: string; body: unknown };

function mockFetch(overrides: Partial<Record<string, (body: unknown) => Response>> = {}) {
  const calls: Call[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = typeof input === "string" ? input : String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ url, method, body });
    const key = `${method} ${url}`;
    if (overrides[key]) {
      return overrides[key]!(body);
    }
    if (key === "GET /api/system/storage") return json(REPORT);
    if (key === "POST /api/system/storage/cleanup-orphans") {
      return json({ removed: (body as { names: string[] }).names, failed: [], freed_bytes: 408 * MB });
    }
    if (key === "POST /api/projects/p-big/archive") {
      return json({ project: { id: "p-big", status: "archived" }, freed_bytes: 850 * MB, failed: [] });
    }
    if (key === "PUT /api/system/storage/limits") return json({ ...REPORT.limits, ...(body as object) });
    if (key === "GET /api/projects/p-arch/restore-estimate") {
      return json({ estimated_download_bytes: 820 * MB, disk_warning: null });
    }
    if (key === "POST /api/projects/p-arch/restore") {
      return json({ project: { id: "p-arch", status: "restoring" }, job: { id: "j", type: "restore" } }, 202);
    }
    return json({ error: { code: "NOT_FOUND", message: `Unexpected ${key}` } }, 404);
  });
  return calls;
}

function renderWith(ui: React.ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <NoticeProvider>
        <MemoryRouter>{ui}</MemoryRouter>
      </NoticeProvider>
    </QueryClientProvider>,
  );
}

function bodyRows(): HTMLElement[] {
  return Array.from(
    screen.getByRole("table", { name: "Pemakaian per project" }).querySelectorAll("tbody tr"),
  ) as HTMLElement[];
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("StorageSection (Pengaturan)", () => {
  it("shows summary, only the 4 largest projects and a link to /penyimpanan", async () => {
    mockFetch();
    renderWith(<StorageSection />);
    expect(await screen.findByText("Data Kliplah 2,3 GB · Model AI 2,9 GB · Sisa disk 117,0 GB")).toBeInTheDocument();
    const titles = bodyRows().map((r) => within(r).getAllByRole("cell")[0].textContent);
    expect(titles).toHaveLength(4);
    expect(titles[0]).toContain("Podcast panjang");
    expect(screen.queryByText("Klip kecil")).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Kelola penyimpanan (5 project)" })).toHaveAttribute("href", "/penyimpanan");
    expect(screen.queryByRole("button", { name: "Bersihkan sisa" })).not.toBeInTheDocument();
  });

  it("archive dialog lists deleted and kept items and warns about unrendered clips; Kembali calls nothing", async () => {
    const calls = mockFetch();
    const user = userEvent.setup();
    renderWith(<StorageSection />);
    await screen.findByRole("table", { name: "Pemakaian per project" });
    await user.click(within(bodyRows()[0]).getByRole("button", { name: "Arsipkan" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("Arsipkan project?")).toBeInTheDocument();
    const deleted = within(dialog).getByText("Dihapus").parentElement as HTMLElement;
    expect(within(deleted).getByText("Video sumber").parentElement).toHaveTextContent("700 MB");
    expect(within(deleted).getByText("Proxy pratinjau").parentElement).toHaveTextContent("100 MB");
    expect(within(deleted).getByText("Audio").parentElement).toHaveTextContent("50 MB");
    expect(within(deleted).getByText("Total").parentElement).toHaveTextContent("850 MB");
    const kept = within(dialog).getByText("Disimpan").parentElement as HTMLElement;
    expect(within(kept).getByText("2 klip usulan (skor 81, 55)")).toBeInTheDocument();
    expect(within(kept).getByText("1 klip disetujui (skor 70)")).toBeInTheDocument();
    expect(within(kept).getByText("1 klip hasil render (skor 60)").parentElement).toHaveTextContent("31 MB");
    expect(within(dialog).getByText("Transkrip dan hasil analisis")).toBeInTheDocument();
    expect(within(dialog).getByRole("link", { name: "Buka video asli" })).toHaveAttribute(
      "href",
      "https://www.youtube.com/watch?v=p-big",
    );
    expect(
      within(dialog).getByText(
        "3 klip belum dirender. Setelah diarsipkan, klip ini baru bisa dirender kalau video dipulihkan.",
      ),
    ).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "Kembali" }));
    expect(calls.some((c) => c.url.includes("/archive"))).toBe(false);
  });

  it("archive dialog has no unrendered warning when every clip is rendered, and upload text differs", async () => {
    mockFetch();
    const user = userEvent.setup();
    renderWith(<StorageSection />);
    await screen.findByRole("table", { name: "Pemakaian per project" });
    await user.click(within(bodyRows()[1]).getByRole("button", { name: "Arsipkan" }));
    let dialog = await screen.findByRole("dialog");
    expect(within(dialog).queryByText(/belum dirender/)).not.toBeInTheDocument();
    expect(within(dialog).getByText("Belum ada klip")).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "Kembali" }));
    await user.click(within(bodyRows()[2]).getByRole("button", { name: "Arsipkan" }));
    dialog = await screen.findByRole("dialog");
    expect(
      within(dialog).getByText("1 klip belum dirender. Setelah diarsipkan, klip ini tidak bisa dirender lagi."),
    ).toBeInTheDocument();
    expect(within(dialog).queryByRole("link", { name: "Buka video asli" })).not.toBeInTheDocument();
  });

  it("Ya, arsipkan calls POST /archive and refreshes", async () => {
    const calls = mockFetch();
    const user = userEvent.setup();
    renderWith(<StorageSection />);
    await screen.findByRole("table", { name: "Pemakaian per project" });
    await user.click(within(bodyRows()[0]).getByRole("button", { name: "Arsipkan" }));
    await user.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Ya, arsipkan" }));
    await waitFor(() => expect(calls.some((c) => c.method === "POST" && c.url === "/api/projects/p-big/archive")).toBe(true));
    await waitFor(() => expect(calls.filter((c) => c.url === "/api/system/storage").length).toBeGreaterThan(1));
    await waitFor(() => expect(capsule()).toHaveTextContent("Project diarsipkan, 850 MB dibebaskan."));
  });

  it("validates and saves limits", async () => {
    const calls = mockFetch();
    const user = userEvent.setup();
    renderWith(<StorageSection />);
    const dataInput = await screen.findByLabelText("Batas data Kliplah (GB)");
    await user.clear(dataInput);
    await user.type(dataInput, "0");
    await user.click(screen.getByRole("button", { name: "Simpan batas" }));
    expect(await screen.findByText("Batas harus bilangan bulat 1 sampai 10000.")).toBeInTheDocument();
    expect(calls.some((c) => c.method === "PUT")).toBe(false);
    await user.clear(dataInput);
    await user.type(dataInput, "1");
    await user.click(screen.getByRole("button", { name: "Simpan batas" }));
    await waitFor(() => {
      const put = calls.find((c) => c.method === "PUT");
      expect(put?.body).toEqual({ data_max_gb: 1, disk_min_free_gb: 20, archive_after_days: 14 });
    });
    await waitFor(() => expect(capsule()).toHaveTextContent("Batas penyimpanan disimpan."));
  });

  it("shows warnings from the report", async () => {
    mockFetch({
      "GET /api/system/storage": () => json({ ...REPORT, warnings: ["Data Kliplah sudah 25,5 GB, melewati batas 20 GB."] }),
    });
    renderWith(<StorageSection />);
    expect(await screen.findByText("Data Kliplah sudah 25,5 GB, melewati batas 20 GB.")).toBeInTheDocument();
  });
});

describe("StoragePage (/penyimpanan)", () => {
  it("lists every project with filters and sorting", async () => {
    mockFetch();
    const user = userEvent.setup();
    renderWith(<StoragePage />);
    expect(await screen.findByRole("heading", { level: 1, name: "Penyimpanan" })).toBeInTheDocument();
    await screen.findByRole("table", { name: "Pemakaian per project" });
    expect(bodyRows()).toHaveLength(5);
    await user.click(screen.getByRole("button", { name: "Diarsipkan" }));
    expect(bodyRows().map((r) => r.textContent)).toEqual([expect.stringContaining("Hearts2Hearts")]);
    await user.click(screen.getByRole("button", { name: "Bisa diarsipkan" }));
    expect(bodyRows()).toHaveLength(4);
    await user.click(screen.getByRole("button", { name: "Aktif" }));
    expect(bodyRows()).toHaveLength(4);
    await user.click(screen.getByRole("button", { name: "Semua" }));
    await user.click(screen.getByRole("button", { name: "Terakhir dipakai" }));
    expect(within(bodyRows()[0]).getAllByRole("cell")[0]).toHaveTextContent("Klip kecil");
  });

  it("archived row opens with the archive note, what is left, the original link and Pulihkan video", async () => {
    const calls = mockFetch();
    const user = userEvent.setup();
    renderWith(<StoragePage />);
    await screen.findByRole("table", { name: "Pemakaian per project" });
    const archRow = bodyRows().find((r) => r.textContent?.includes("Hearts2Hearts")) as HTMLElement;
    await user.click(within(archRow).getByRole("button", { name: "Rincian" }));
    expect(screen.getByText("Diarsipkan 4 Des 2026, 873 MB dibebaskan")).toBeInTheDocument();
    expect(screen.getByText("Video sumber").parentElement).toHaveTextContent("800 MB");
    expect(screen.queryByText("File unggahan asli")).not.toBeInTheDocument();
    expect(screen.getByText("Transkrip, analisis, dan berkas lain").parentElement).toHaveTextContent("10 MB");
    expect(screen.getByText("3 klip ditolak (skor 31, 20, 15)")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Buka video asli" })).toHaveAttribute(
      "href",
      "https://www.youtube.com/watch?v=p-arch",
    );
    await user.click(screen.getByRole("button", { name: "Pulihkan video" }));
    const dialog = await screen.findByRole("dialog");
    expect(await within(dialog).findByText("Perkiraan unduhan sekitar 820 MB.")).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "Ya, pulihkan" }));
    await waitFor(() => expect(calls.some((c) => c.method === "POST" && c.url === "/api/projects/p-arch/restore")).toBe(true));
    await waitFor(() => expect(capsule()).toHaveTextContent("Pemulihan video masuk antrean."));
  });

  it("restore dialog shows the disk warning", async () => {
    mockFetch({
      "GET /api/projects/p-arch/restore-estimate": () =>
        json({
          estimated_download_bytes: 820 * MB,
          disk_warning: "Unduhan ini (sekitar 820 MB) akan membuat sisa disk di bawah batas 20 GB.",
        }),
    });
    const user = userEvent.setup();
    renderWith(<StoragePage />);
    await screen.findByRole("table", { name: "Pemakaian per project" });
    await user.click(screen.getByRole("button", { name: "Diarsipkan" }));
    await user.click(screen.getByRole("button", { name: "Rincian" }));
    await user.click(screen.getByRole("button", { name: "Pulihkan video" }));
    expect(
      await screen.findByText("Unduhan ini (sekitar 820 MB) akan membuat sisa disk di bawah batas 20 GB."),
    ).toBeInTheDocument();
  });

  it("Bersihkan sisa sends only listed names", async () => {
    const calls = mockFetch();
    const user = userEvent.setup();
    renderWith(<StoragePage />);
    await user.click(await screen.findByRole("button", { name: "Bersihkan sisa" }));
    const dialog = await screen.findByRole("dialog");
    expect(
      within(dialog).getByText("Hapus 2 folder sisa (408 MB)? Folder ini tidak terhubung ke project mana pun."),
    ).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "Ya, hapus" }));
    await waitFor(() => {
      const post = calls.find((c) => c.url === "/api/system/storage/cleanup-orphans");
      expect(post?.body).toEqual({ names: ["projects/W_-dyVlXbLA", "projects/1b532e65"] });
    });
    await waitFor(() => expect(capsule()).toHaveTextContent("2 folder sisa dihapus, 408 MB dibebaskan."));
  });

  it("shows partial-failure message", async () => {
    mockFetch({
      "POST /api/system/storage/cleanup-orphans": () =>
        json({
          removed: ["projects/1b532e65"],
          failed: [{ name: "projects/W_-dyVlXbLA", reason: "Berkas sedang dipakai: source.mp4" }],
          freed_bytes: 81 * MB,
        }),
    });
    const user = userEvent.setup();
    renderWith(<StoragePage />);
    await user.click(await screen.findByRole("button", { name: "Bersihkan sisa" }));
    await user.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Ya, hapus" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "1 berkas tidak bisa dihapus (sedang dipakai). Coba lagi nanti.",
    );
    expect(queryCapsule()).toBeNull();
  });

  it("a failed video restore stays in the page as an alert", async () => {
    mockFetch({
      "POST /api/projects/p-arch/restore": () => json({ error: { code: "NO_SPACE", message: "Ruang disk penuh." } }, 409),
    });
    const user = userEvent.setup();
    renderWith(<StoragePage />);
    await screen.findByRole("table", { name: "Pemakaian per project" });
    await user.click(screen.getByRole("button", { name: "Diarsipkan" }));
    await user.click(screen.getByRole("button", { name: "Rincian" }));
    await user.click(screen.getByRole("button", { name: "Pulihkan video" }));
    await user.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Ya, pulihkan" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Ruang disk penuh.");
    expect(queryCapsule()).toBeNull();
  });

  it("pages after 20 projects", async () => {
    const many = Array.from({ length: 23 }, (_, i) => project(`p${i}`, `Project ${i}`, "ready", (100 - i) * MB));
    mockFetch({ "GET /api/system/storage": () => json({ ...REPORT, projects: many }) });
    const user = userEvent.setup();
    renderWith(<StoragePage />);
    await screen.findByRole("table", { name: "Pemakaian per project" });
    expect(bodyRows()).toHaveLength(20);
    expect(screen.getByText("Halaman 1 dari 2")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Berikutnya" }));
    expect(bodyRows()).toHaveLength(3);
  });
});
