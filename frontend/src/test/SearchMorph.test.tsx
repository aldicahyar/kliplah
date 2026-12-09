import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SearchMorph } from "../components/SearchMorph";

const ROUTES = [
  { to: "/", label: "Project" },
  { to: "/tinjau", label: "Antrean tinjau" },
] as const;

function mockCorpusFetch() {
  return vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    const url = typeof input === "string" ? input : input instanceof Request ? input.url : String(input);
    if (url.endsWith("/api/projects")) {
      return new Response(
        JSON.stringify([
          {
            id: "p1",
            source_type: "youtube",
            title: "Podcast Mingguan",
            channel: "Kanal Satu",
            status: "ready",
            clip_counts: { proposed: 1, ready: 0, approved: 0, rendering: 0, rendered: 0, render_failed: 0, rejected: 0 },
          },
        ]),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    if (url.includes("/api/clips")) {
      return new Response(
        JSON.stringify({
          items: [
            {
              id: "c1",
              project_id: "p1",
              project_title: "Podcast Mingguan",
              hook_text: "Tips Rapat Cepat",
              hook_options: ["Tips Rapat Cepat"],
              status: "proposed",
            },
          ],
          total: 1,
          page: 1,
          page_size: 100,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    return new Response("{}", { status: 404 });
  });
}

function renderSearch(onNavigate = vi.fn()) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return {
    onNavigate,
    ...render(
      <QueryClientProvider client={client}>
        <SearchMorph routes={ROUTES} onNavigate={onNavigate} />
      </QueryClientProvider>,
    ),
  };
}

describe("SearchMorph V12", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("hasil diperbarui 120 ms setelah ketikan terakhir, bukan per ketukan", async () => {
    mockCorpusFetch();
    vi.useFakeTimers();
    renderSearch();

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /cari project, klip/i }));
      await Promise.resolve();
      await Promise.resolve();
    });

    const input = screen.getByRole("combobox");
    fireEvent.change(input, { target: { value: "rapat" } });

    // Before 120ms: results still reflect initial empty query (both Podcast Mingguan & Tips Rapat Cepat)
    expect(screen.getByText("Podcast Mingguan")).toBeInTheDocument();

    act(() => {
      vi.advanceTimersByTime(119);
    });
    expect(screen.getByText("Podcast Mingguan")).toBeInTheDocument();

    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(screen.queryByText("Podcast Mingguan")).not.toBeInTheDocument();
    expect(screen.getByRole("option", { name: /Tips Rapat Cepat/i })).toBeInTheDocument();
  });

  it("Enter sebelum jeda debounce habis memilih hasil teratas untuk teks terkini, bukan hasil lama", async () => {
    mockCorpusFetch();
    const { onNavigate } = renderSearch();

    fireEvent.click(screen.getByRole("button", { name: /cari project, klip/i }));
    expect(await screen.findByText("Podcast Mingguan")).toBeInTheDocument();
    // Freeze the 120 ms debounce so Enter lands inside the window.
    vi.useFakeTimers();

    const input = screen.getByRole("combobox");
    fireEvent.change(input, { target: { value: "rapat" } });
    fireEvent.keyDown(input, { key: "Enter" });

    expect(onNavigate).toHaveBeenCalledTimes(1);
    expect(onNavigate).toHaveBeenCalledWith("/tinjau?highlight=c1");
  });

  it("judul hasil memuat <mark> pada kata yang cocok dan 'klip:' hanya menampilkan grup Klip", async () => {
    mockCorpusFetch();
    const user = userEvent.setup();
    renderSearch();

    await user.click(screen.getByRole("button", { name: /cari project, klip/i }));
    const input = screen.getByRole("combobox");
    await user.type(input, "klip:rapat");

    const listbox = await screen.findByRole("listbox", { name: "Hasil pencarian" });
    await waitFor(() => {
      expect(listbox.querySelector("mark")?.textContent).toBe("Rapat");
    });

    expect(within(listbox).queryByText("Project")).toBeNull();
    expect(within(listbox).queryByText("Halaman")).toBeNull();
    expect(within(listbox).getByText("Klip")).toBeInTheDocument();
  });

  it("memilih hasil menyimpan kueri; membuka ulang dengan input kosong menampilkan Terbaru di atas, Enter mengisi input, Hapus riwayat mengosongkan", async () => {
    mockCorpusFetch();
    const onNavigate = vi.fn();
    const user = userEvent.setup();
    renderSearch(onNavigate);

    await user.click(screen.getByRole("button", { name: /cari project, klip/i }));
    const input = screen.getByRole("combobox");
    await user.type(input, "rapat");
    const hit = await screen.findByRole("option", { name: /Tips Rapat Cepat/i });
    await user.click(hit);
    expect(onNavigate).toHaveBeenCalledTimes(1);

    // Reopen with empty input
    await user.click(screen.getByRole("button", { name: /cari project, klip/i }));
    const listbox = screen.getByRole("listbox", { name: "Hasil pencarian" });
    const groupLabels = Array.from(listbox.querySelectorAll(".search-group-label")).map((el) =>
      el.textContent?.trim(),
    );
    expect(groupLabels[0]).toContain("Terbaru");

    const recentOpt = within(listbox).getByRole("option", { name: "rapat" });
    expect(recentOpt).toHaveAttribute("aria-selected", "true");

    // Enter on recent item fills input and does NOT navigate
    await user.keyboard("{Enter}");
    expect(onNavigate).toHaveBeenCalledTimes(1);
    expect((screen.getByRole("combobox") as HTMLInputElement).value).toBe("rapat");

    // Clear input and click Hapus riwayat
    await user.clear(screen.getByRole("combobox"));
    await user.click(screen.getByRole("button", { name: "Hapus riwayat" }));
    expect(within(listbox).queryByText("Terbaru")).toBeNull();
  });

  it("korpus belum datang: LoadingRule 'Memuat daftar project dan klip' tampil", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(() => new Promise(() => {}));
    const user = userEvent.setup();
    renderSearch();

    await user.click(screen.getByRole("button", { name: /cari project, klip/i }));
    const status = screen.getByRole("status");
    expect(status).toHaveTextContent("Memuat daftar project dan klip");
  });
});
