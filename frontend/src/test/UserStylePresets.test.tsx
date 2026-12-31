import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { EditAction } from "../editor/doc";
import { StylePresetGallery } from "../editor/library/StylePresetGallery";
import { isTypingTarget } from "../editor/shortcuts";
import { applyPresetToStyle } from "../editor/stylePresets";
import { NoticeProvider } from "../components/notice/NoticeProvider";
import { capsule } from "./noticeHarness";

interface MockUserPreset {
  id: string;
  name: string;
  style: Record<string, unknown> | null;
  problem: string | null;
  created_at: string;
  updated_at: string;
}

const BUILTIN_STYLE = {
  font_family: "Anton",
  subtitle: { color: "#FFFFFF", words_per_line: 3, animation: { mode: "word", type: "pop" } },
  hook: { color: "#FFFFFF", animation: { in: "pop", out: "fade" } },
};

const BUILTINS = [
  { id: "podcast-kuning", name: "Podcast Kuning", description: "Gaya bawaan.", style: BUILTIN_STYLE },
];

const INITIAL_DOC_STYLE: Record<string, unknown> = {
  font_family: "Anton",
  subtitle: { color: "#112233", words_per_line: 2, animation: { mode: "none", type: "pop" } },
  hook: { color: "#AABBCC", animation: { in: "none", out: "none" } },
  background: { type: "solid", color: "#000000" },
};

function json(data: unknown, status = 200) {
  return Promise.resolve(
    new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } }),
  );
}

function makePreset(id: string, name: string, style: Record<string, unknown> | null, problem: string | null = null): MockUserPreset {
  const ts = "2026-12-27T00:00:00Z";
  return { id, name, style, problem, created_at: ts, updated_at: ts };
}

function createServer(initial: MockUserPreset[] = []) {
  let list = [...initial];
  let seq = 1;
  const calls: Array<{ method: string; url: string; body: unknown }> = [];
  let override: ((method: string, url: string, body: unknown) => Promise<Response> | null) | null = null;

  const fetchMock = vi.fn(async (input: string, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
    calls.push({ method, url, body });

    if (override) {
      const custom = override(method, url, body);
      if (custom) return custom;
    }

    if (url.includes("/api/system/fonts")) return json({ fonts: [] });
    if (url.includes("/api/system/style-presets")) return json({ presets: BUILTINS });

    if (url === "/api/style-presets" && method === "GET") {
      return json({ presets: list });
    }
    if (url === "/api/style-presets" && method === "POST") {
      const payload = body as { name: string; style: Record<string, unknown> };
      const created = makePreset(`u-created-${seq++}`, payload.name, payload.style);
      list = [created, ...list];
      return json(created, 201);
    }
    const match = url.match(/^\/api\/style-presets\/([^/]+)$/);
    if (match && method === "PATCH") {
      const id = decodeURIComponent(match[1]);
      const idx = list.findIndex((p) => p.id === id);
      if (idx === -1) return json({ error: { code: "NOT_FOUND", message: "Preset tidak ditemukan." } }, 404);
      const payload = body as { name?: string; style?: Record<string, unknown> };
      const updated = {
        ...list[idx],
        ...(payload.name !== undefined ? { name: payload.name } : {}),
        ...(payload.style !== undefined ? { style: payload.style, problem: null } : {}),
      };
      list = list.map((p, i) => (i === idx ? updated : p));
      return json(updated);
    }
    if (match && method === "DELETE") {
      const id = decodeURIComponent(match[1]);
      list = list.filter((p) => p.id !== id);
      return new Response(null, { status: 204 });
    }
    return json({ error: { code: "NOT_FOUND", message: "Not found" } }, 404);
  });

  return {
    fetchMock,
    calls,
    setOverride(fn: typeof override) {
      override = fn;
    },
    setList(next: MockUserPreset[]) {
      list = [...next];
    },
  };
}

function renderGallery(options?: { locked?: boolean; initialStyle?: Record<string, unknown> }) {
  const dispatch = vi.fn();
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  let setStyleExternal: ((next: Record<string, unknown>) => void) | null = null;

  function Editor() {
    const [docStyle, setDocStyle] = useState(options?.initialStyle ?? INITIAL_DOC_STYLE);
    setStyleExternal = setDocStyle;
    const handleDispatch = (action: EditAction, onApplied?: () => void) => {
      dispatch(action);
      onApplied?.();
      if (action.type === "applyStylePreset") {
        setDocStyle((prev) => applyPresetToStyle(prev, action.presetStyle));
      }
    };
    return (
      <QueryClientProvider client={qc}>
        <StylePresetGallery
          docStyle={docStyle}
          locked={options?.locked ?? false}
          onApplyStyle={handleDispatch}
        />
      </QueryClientProvider>
    );
  }

  render(<Editor />, { wrapper: NoticeProvider });
  return {
    dispatch,
    setDocStyle: (next: Record<string, unknown>) => {
      act(() => {
        setStyleExternal?.(next);
      });
    },
  };
}

describe("UserStylePresets (Task 4)", () => {
  let server: ReturnType<typeof createServer>;

  beforeEach(() => {
    server = createServer();
    vi.stubGlobal("fetch", server.fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("sends the style on screen, then shows the new tile as active", async () => {
    const { dispatch, setDocStyle } = renderGallery();
    const saveBtn = await screen.findByRole("button", { name: "+ Simpan gaya klip ini" });
    const latestStyle = {
      ...INITIAL_DOC_STYLE,
      subtitle: { color: "#FF0055", words_per_line: 2, animation: { mode: "none", type: "pop" } },
    };
    setDocStyle(latestStyle);

    fireEvent.click(saveBtn);
    const input = screen.getByLabelText("Nama preset");
    expect(input).toHaveFocus();
    fireEvent.change(input, { target: { value: "Gaya Kanal" } });
    fireEvent.submit(input.closest("form") as HTMLFormElement);

    const tile = await screen.findByRole("button", {
      name: "Terapkan preset Gaya Kanal: Preset buatan sendiri.",
    });
    expect(tile).toHaveAttribute("aria-pressed", "true");
    const post = server.calls.find((c) => c.method === "POST");
    expect(post?.body).toEqual({ name: "Gaya Kanal", style: latestStyle });
    expect(capsule()).toHaveTextContent('Preset "Gaya Kanal" disimpan.');
    expect(screen.getByRole("button", { name: "+ Simpan gaya klip ini" })).toHaveFocus();
    expect(dispatch).not.toHaveBeenCalled();
  });

  it("keeps the typed name when saving fails", async () => {
    server.setOverride((method) =>
      method === "POST"
        ? json({ error: { code: "INVALID_STATE", message: "Preset bernama 'Gaya Kanal' sudah ada." } }, 409)
        : null,
    );
    renderGallery();
    fireEvent.click(await screen.findByRole("button", { name: "+ Simpan gaya klip ini" }));
    const input = screen.getByLabelText("Nama preset");
    fireEvent.change(input, { target: { value: "Gaya Kanal" } });
    fireEvent.submit(input.closest("form") as HTMLFormElement);

    expect(await screen.findByRole("alert")).toHaveTextContent("Preset bernama 'Gaya Kanal' sudah ada.");
    expect(input).toHaveValue("Gaya Kanal");
  });

  it("sends one request while saving", async () => {
    let resolvePost!: (res: Response) => void;
    server.setOverride((method) =>
      method === "POST"
        ? new Promise<Response>((resolve) => {
            resolvePost = resolve;
          })
        : null,
    );
    renderGallery();
    fireEvent.click(await screen.findByRole("button", { name: "+ Simpan gaya klip ini" }));
    const input = screen.getByLabelText("Nama preset");
    fireEvent.change(input, { target: { value: "Gaya Kanal" } });
    fireEvent.submit(input.closest("form") as HTMLFormElement);

    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Simpan" })).toBeDisabled();
    });
    fireEvent.submit(input.closest("form") as HTMLFormElement);
    expect(server.calls.filter((c) => c.method === "POST")).toHaveLength(1);

    const created = makePreset("u-1", "Gaya Kanal", INITIAL_DOC_STYLE);
    server.setList([created]);
    resolvePost(
      new Response(JSON.stringify(created), {
        status: 201,
        headers: { "Content-Type": "application/json" },
      }),
    );
    await screen.findByRole("button", {
      name: "Terapkan preset Gaya Kanal: Preset buatan sendiri.",
    });
  });

  it("keys typed in the name stay in the form", async () => {
    const windowEsc = vi.fn();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") windowEsc();
    };
    window.addEventListener("keydown", onKey);
    try {
      renderGallery();
      fireEvent.click(await screen.findByRole("button", { name: "+ Simpan gaya klip ini" }));
      const input = screen.getByLabelText("Nama preset");
      expect(isTypingTarget(input)).toBe(true);
      fireEvent.keyDown(input, { key: "Escape" });
      expect(windowEsc).not.toHaveBeenCalled();
      expect(screen.queryByLabelText("Nama preset")).not.toBeInTheDocument();
    } finally {
      window.removeEventListener("keydown", onKey);
    }
  });

  it("applies an own preset with one applyStylePreset action", async () => {
    const presetStyle = {
      font_family: "Anton",
      subtitle: { color: "#00FFAA", words_per_line: 3, animation: { mode: "none", type: "pop" } },
      hook: { color: "#FFFFFF", animation: { in: "none", out: "none" } },
    };
    server.setList([makePreset("u-1", "Gaya Kanal", presetStyle)]);
    const { dispatch } = renderGallery();
    const tile = await screen.findByRole("button", {
      name: "Terapkan preset Gaya Kanal: Preset buatan sendiri.",
    });
    fireEvent.click(tile);
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(dispatch).toHaveBeenCalledWith({ type: "applyStylePreset", presetStyle });
    expect(capsule()).toHaveTextContent('Preset "Gaya Kanal" diterapkan.');
  });

  it("groups are titled only when there are own presets", async () => {
    renderGallery();
    await screen.findByRole("button", { name: "Terapkan preset Podcast Kuning: Gaya bawaan." });
    expect(screen.queryByText("Preset saya")).not.toBeInTheDocument();
    expect(screen.queryByText("Bawaan")).not.toBeInTheDocument();

    server.setList([makePreset("u-1", "Gaya Kanal", BUILTIN_STYLE)]);
    renderGallery();
    const ownHeading = await screen.findByText("Preset saya");
    const builtinHeading = screen.getByText("Bawaan");
    expect(ownHeading.compareDocumentPosition(builtinHeading) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("own list failing leaves the built-in presets usable", async () => {
    let fail = true;
    server.setOverride((method, url) =>
      method === "GET" && url === "/api/style-presets" && fail
        ? json({ error: { code: "UNKNOWN", message: "boom" } }, 500)
        : null,
    );
    const { dispatch } = renderGallery();
    expect(await screen.findByRole("alert")).toHaveTextContent("Preset saya gagal dimuat.");
    const builtinTile = await screen.findByRole("button", {
      name: "Terapkan preset Podcast Kuning: Gaya bawaan.",
    });
    fireEvent.click(builtinTile);
    expect(dispatch).toHaveBeenCalledTimes(1);

    fail = false;
    fireEvent.click(screen.getByRole("button", { name: "Coba lagi" }));
    await waitFor(() => {
      expect(screen.queryByText("Preset saya gagal dimuat.")).not.toBeInTheDocument();
    });
  });

  it("a broken preset shows its problem and cannot be applied", async () => {
    server.setList([makePreset("u-1", "Huruf Hilang", null, "Huruf 'Hilang' tidak tersedia lagi.")]);
    renderGallery();
    const group = await screen.findByRole("group", { name: "Preset saya" });
    expect(within(group).getByText("Huruf Hilang")).toBeInTheDocument();
    expect(within(group).getByText("Huruf 'Hilang' tidak tersedia lagi.")).toBeInTheDocument();
    expect(within(group).queryByRole("button", { name: /^Terapkan preset / })).not.toBeInTheDocument();
  });

  it("a locked clip can still save a preset", async () => {
    server.setList([makePreset("u-1", "Lama", BUILTIN_STYLE)]);
    renderGallery({ locked: true });
    const tile = await screen.findByRole("button", { name: "Terapkan preset Lama: Preset buatan sendiri." });
    expect(tile).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "+ Simpan gaya klip ini" }));
    const input = screen.getByLabelText("Nama preset");
    fireEvent.change(input, { target: { value: "Baru" } });
    fireEvent.submit(input.closest("form") as HTMLFormElement);
    await waitFor(() => expect(capsule()).toHaveTextContent('Preset "Baru" disimpan.'));
  });
});

describe("UserStylePresets (Task 5)", () => {
  let server: ReturnType<typeof createServer>;

  beforeEach(() => {
    server = createServer([makePreset("u-1", "Gaya Kanal", BUILTIN_STYLE)]);
    vi.stubGlobal("fetch", server.fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const openMenu = async (name = "Gaya Kanal") => {
    const btn = await screen.findByRole("button", { name: `Menu preset ${name}` });
    fireEvent.click(btn);
    return btn;
  };

  it("opening the menu does not apply the preset", async () => {
    const { dispatch } = renderGallery();
    const btn = await openMenu();
    expect(btn).toHaveTextContent("\u22ef");
    const menu = screen.getByRole("menu", { name: "Menu preset Gaya Kanal" });
    expect(within(menu).getByRole("menuitem", { name: "Ganti nama" })).toBeInTheDocument();
    expect(
      within(menu).getByRole("menuitem", { name: "Perbarui dengan gaya klip ini" }),
    ).toBeInTheDocument();
    expect(within(menu).getByRole("menuitem", { name: "Hapus" })).toBeInTheDocument();
    expect(dispatch).not.toHaveBeenCalled();

    const builtinGroup = screen.getByRole("group", { name: "Preset gaya" });
    expect(within(builtinGroup).queryByRole("button", { name: /^Menu preset / })).not.toBeInTheDocument();
  });

  it("renames in place", async () => {
    renderGallery();
    await openMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "Ganti nama" }));
    const input = screen.getByLabelText("Nama preset");
    expect(input).toHaveValue("Gaya Kanal");
    expect(input).toHaveFocus();

    // Escape cancels without any PATCH.
    fireEvent.keyDown(input, { key: "Escape" });
    expect(screen.queryByLabelText("Nama preset")).not.toBeInTheDocument();
    expect(server.calls.filter((c) => c.method === "PATCH")).toHaveLength(0);
    expect(screen.getByRole("button", { name: "Menu preset Gaya Kanal" })).toHaveFocus();

    // 409 shows message and keeps typed text.
    server.setOverride((method) =>
      method === "PATCH"
        ? json({ error: { code: "INVALID_STATE", message: "Preset bernama 'Kanal Baru' sudah ada." } }, 409)
        : null,
    );
    await openMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "Ganti nama" }));
    const retryInput = screen.getByLabelText("Nama preset");
    fireEvent.change(retryInput, { target: { value: "Kanal Baru" } });
    fireEvent.submit(retryInput.closest("form") as HTMLFormElement);
    expect(await screen.findByRole("alert")).toHaveTextContent("Preset bernama 'Kanal Baru' sudah ada.");
    expect(retryInput).toHaveValue("Kanal Baru");

    // Success sends PATCH { name } only and returns focus to menu button.
    server.setOverride(null);
    fireEvent.submit(retryInput.closest("form") as HTMLFormElement);
    await waitFor(() => expect(capsule()).toHaveTextContent('Nama preset diganti menjadi "Kanal Baru".'));
    const patchCalls = server.calls.filter((c) => c.method === "PATCH");
    expect(patchCalls[patchCalls.length - 1]?.body).toEqual({ name: "Kanal Baru" });
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Menu preset Kanal Baru" })).toHaveFocus();
    });
  });

  it("overwrites with the style at the time of confirming", async () => {
    server.setList([
      makePreset("u-2", "Atas", BUILTIN_STYLE),
      makePreset("u-1", "Gaya Kanal", BUILTIN_STYLE),
    ]);
    const { setDocStyle } = renderGallery();
    await openMenu("Gaya Kanal");
    fireEvent.click(screen.getByRole("menuitem", { name: "Perbarui dengan gaya klip ini" }));
    expect(screen.getByRole("dialog")).toHaveTextContent(
      'Gaya lama preset "Gaya Kanal" akan diganti dan tidak bisa dikembalikan. Klip yang sudah memakainya tidak berubah.',
    );

    const updatedStyle = {
      ...INITIAL_DOC_STYLE,
      subtitle: { color: "#123456", words_per_line: 2, animation: { mode: "none", type: "pop" } },
    };
    setDocStyle(updatedStyle);
    fireEvent.click(screen.getByRole("button", { name: "Perbarui" }));

    await waitFor(() => expect(capsule()).toHaveTextContent('Preset "Gaya Kanal" diperbarui.'));
    const patch = server.calls.find((c) => c.method === "PATCH");
    expect(patch?.body).toEqual({ style: updatedStyle });
    const group = screen.getByRole("group", { name: "Preset saya" });
    const applyBtns = within(group).getAllByRole("button", { name: /^Terapkan preset / });
    expect(applyBtns[0]).toHaveAccessibleName("Terapkan preset Atas: Preset buatan sendiri.");
    expect(applyBtns[1]).toHaveAccessibleName("Terapkan preset Gaya Kanal: Preset buatan sendiri.");
  });

  it("deletes after confirming", async () => {
    renderGallery();
    await openMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "Hapus" }));
    expect(screen.getByRole("dialog")).toHaveTextContent(
      'Preset "Gaya Kanal" akan dihapus dan tidak bisa dikembalikan. Klip yang sudah memakainya tidak berubah.',
    );

    fireEvent.click(screen.getByRole("button", { name: "Batal" }));
    expect(server.calls.filter((c) => c.method === "DELETE")).toHaveLength(0);
    expect(screen.getByRole("button", { name: "Menu preset Gaya Kanal" })).toBeInTheDocument();

    await openMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "Hapus" }));
    fireEvent.click(screen.getByRole("button", { name: "Hapus" }));
    await waitFor(() => expect(capsule()).toHaveTextContent('Preset "Gaya Kanal" dihapus.'));
    expect(screen.queryByRole("button", { name: "Menu preset Gaya Kanal" })).not.toBeInTheDocument();
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "+ Simpan gaya klip ini" })).toHaveFocus();
    });
  });

  it("keeps the dialog open with the message when the request fails", async () => {
    let rejectDelete!: (res: Response) => void;
    server.setOverride((method) =>
      method === "DELETE"
        ? new Promise<Response>((resolve) => {
            rejectDelete = resolve;
          })
        : null,
    );
    renderGallery();
    await openMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "Hapus" }));
    const confirmBtn = screen.getByRole("button", { name: "Hapus" });
    fireEvent.click(confirmBtn);

    await waitFor(() => expect(confirmBtn).toBeDisabled());
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    expect(screen.getByRole("dialog")).toBeInTheDocument();

    rejectDelete(
      new Response(JSON.stringify({ error: { code: "UNKNOWN", message: "Gagal hapus di server." } }), {
        status: 500,
        headers: { "Content-Type": "application/json" },
      }),
    );
    const dialog = screen.getByRole("dialog");
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("Gagal hapus di server.");
    expect(screen.getByRole("button", { name: "Menu preset Gaya Kanal" })).toBeInTheDocument();
  });

  it("reloads the list when the preset is gone", async () => {
    renderGallery();
    await openMenu();
    const getsBefore = server.calls.filter((c) => c.method === "GET" && c.url === "/api/style-presets").length;
    server.setList([]);
    fireEvent.click(screen.getByRole("menuitem", { name: "Ganti nama" }));
    const input = screen.getByLabelText("Nama preset");
    fireEvent.change(input, { target: { value: "Baru" } });
    fireEvent.submit(input.closest("form") as HTMLFormElement);

    expect(await screen.findByRole("alert")).toHaveTextContent("Preset tidak ditemukan.");
    await waitFor(() => {
      const getsAfter = server.calls.filter((c) => c.method === "GET" && c.url === "/api/style-presets").length;
      expect(getsAfter).toBeGreaterThan(getsBefore);
    });
  });

  it("returns focus to the menu button when a dialog closes", async () => {
    renderGallery();
    const menuButton = () => screen.getByRole("button", { name: "Menu preset Gaya Kanal" });

    await openMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "Perbarui dengan gaya klip ini" }));
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(menuButton()).toHaveFocus();

    await openMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "Hapus" }));
    fireEvent.click(screen.getByRole("button", { name: "Batal" }));
    expect(menuButton()).toHaveFocus();

    await openMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "Perbarui dengan gaya klip ini" }));
    fireEvent.click(screen.getByRole("button", { name: "Perbarui" }));
    await waitFor(() => expect(capsule()).toHaveTextContent('Preset "Gaya Kanal" diperbarui.'));
    expect(menuButton()).toHaveFocus();
  });

  it("keeps the message after the list drops a preset that is gone", async () => {
    renderGallery();
    await openMenu();
    server.setList([]);
    fireEvent.click(screen.getByRole("menuitem", { name: "Ganti nama" }));
    const input = screen.getByLabelText("Nama preset");
    fireEvent.change(input, { target: { value: "Baru" } });
    fireEvent.submit(input.closest("form") as HTMLFormElement);

    await waitFor(() => {
      expect(screen.queryByRole("button", { name: "Menu preset Gaya Kanal" })).not.toBeInTheDocument();
    });
    expect(await screen.findByRole("alert")).toHaveTextContent("Preset tidak ditemukan.");
    const saveBtn = screen.getByRole("button", { name: "+ Simpan gaya klip ini" });
    await waitFor(() => expect(saveBtn).toHaveFocus());

    // The next action takes the old message away.
    fireEvent.click(saveBtn);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("moves focus to the save button when an overwritten preset is gone", async () => {
    renderGallery();
    await openMenu();
    server.setList([]);
    fireEvent.click(screen.getByRole("menuitem", { name: "Perbarui dengan gaya klip ini" }));
    fireEvent.click(screen.getByRole("button", { name: "Perbarui" }));

    const dialog = screen.getByRole("dialog");
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("Preset tidak ditemukan.");
    await waitFor(() => {
      expect(screen.queryByRole("button", { name: "Menu preset Gaya Kanal" })).not.toBeInTheDocument();
    });
    expect(within(dialog).getByRole("alert")).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole("button", { name: "Batal" }));
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "+ Simpan gaya klip ini" })).toHaveFocus();
    });
  });

  it("keeps the caret in the name while saving and after a failure", async () => {
    let answerPost!: (res: Response) => void;
    server.setOverride((method) =>
      method === "POST"
        ? new Promise<Response>((resolve) => {
            answerPost = resolve;
          })
        : null,
    );
    renderGallery();
    fireEvent.click(await screen.findByRole("button", { name: "+ Simpan gaya klip ini" }));
    const input = screen.getByLabelText("Nama preset");
    fireEvent.change(input, { target: { value: "Gaya Kanal" } });
    // Pressing the button moves focus to it, and it is about to be disabled.
    const submitBtn = screen.getByRole("button", { name: "Simpan" });
    submitBtn.focus();
    fireEvent.click(submitBtn);

    // A disabled field drops focus to the page in a browser (not in jsdom), where Backspace deletes timeline items.
    await waitFor(() => expect(input).toHaveAttribute("readonly"));
    expect(input).toBeEnabled();
    expect(input).toHaveFocus();
    answerPost(
      new Response(JSON.stringify({ error: { code: "INVALID_STATE", message: "Nama sudah ada." } }), {
        status: 409,
        headers: { "Content-Type": "application/json" },
      }),
    );
    expect(await screen.findByRole("alert")).toHaveTextContent("Nama sudah ada.");
    expect(input).not.toHaveAttribute("readonly");
    expect(input).toHaveFocus();
  });

  it("does not take focus from a field the user has moved to", async () => {
    render(<input aria-label="Lain" />);
    renderGallery();
    await openMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "Ganti nama" }));
    const input = screen.getByLabelText("Nama preset");
    fireEvent.change(input, { target: { value: "Kanal Baru" } });
    fireEvent.submit(input.closest("form") as HTMLFormElement);
    const other = screen.getByLabelText("Lain");
    other.focus();
    await waitFor(() => expect(capsule()).toHaveTextContent("Kanal Baru"));
    await waitFor(() => expect(screen.queryByLabelText("Nama preset")).not.toBeInTheDocument());
    expect(other).toHaveFocus();
  });

  it("moves focus to the open save form when a preset is deleted", async () => {
    renderGallery();
    fireEvent.click(await screen.findByRole("button", { name: "+ Simpan gaya klip ini" }));
    await openMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "Hapus" }));
    fireEvent.click(screen.getByRole("button", { name: "Hapus" }));
    await waitFor(() => expect(capsule()).toHaveTextContent('Preset "Gaya Kanal" dihapus.'));
    await waitFor(() => expect(screen.getByLabelText("Nama preset")).toHaveFocus());
  });

  it("clears old messages when the next action starts", async () => {
    server.setList([makePreset("u-1", "Gaya Kanal", BUILTIN_STYLE), makePreset("u-2", "Kedua", BUILTIN_STYLE)]);
    renderGallery();
    const rename = async (from: string, to: string) => {
      await openMenu(from);
      fireEvent.click(screen.getByRole("menuitem", { name: "Ganti nama" }));
      const input = screen.getByLabelText("Nama preset");
      fireEvent.change(input, { target: { value: to } });
      fireEvent.submit(input.closest("form") as HTMLFormElement);
    };
    await rename("Gaya Kanal", "Pertama");
    await waitFor(() => expect(capsule()).toHaveTextContent("Pertama"));
    await screen.findByRole("button", { name: "Menu preset Pertama" });

    server.setList([makePreset("u-2", "Kedua", BUILTIN_STYLE)]);
    await rename("Pertama", "Baru");
    await waitFor(() => {
      expect(screen.queryByRole("button", { name: "Menu preset Pertama" })).not.toBeInTheDocument();
    });
    expect(await screen.findByRole("alert")).toHaveTextContent("Preset tidak ditemukan.");
    // The failed rename reports nothing new; the earlier notice simply runs out.
    expect(capsule()).not.toHaveTextContent("Baru");

    fireEvent.click(screen.getByRole("button", { name: "Terapkan preset Kedua: Preset buatan sendiri." }));
    expect(capsule()).toHaveTextContent('Preset "Kedua" diterapkan.');
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("Escape in the dialog does not reach the editor shortcuts", async () => {
    const onWindowKey = vi.fn();
    window.addEventListener("keydown", onWindowKey);
    try {
      renderGallery();
      await openMenu();
      fireEvent.click(screen.getByRole("menuitem", { name: "Hapus" }));
      fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
      expect(onWindowKey).not.toHaveBeenCalled();
    } finally {
      window.removeEventListener("keydown", onWindowKey);
    }
  });

  it("a broken preset can be repaired", async () => {
    server.setList([makePreset("u-1", "Rusak", null, "Huruf 'Hilang' tidak tersedia lagi.")]);
    renderGallery();
    await openMenu("Rusak");
    fireEvent.click(screen.getByRole("menuitem", { name: "Perbarui dengan gaya klip ini" }));
    fireEvent.click(screen.getByRole("button", { name: "Perbarui" }));

    expect(
      await screen.findByRole("button", { name: "Terapkan preset Rusak: Preset buatan sendiri." }),
    ).toBeInTheDocument();
  });

  it("a broken preset can be renamed and deleted while it stays broken", async () => {
    server.setList([makePreset("u-1", "Rusak", null, "Huruf 'Hilang' tidak tersedia lagi.")]);
    renderGallery();
    await openMenu("Rusak");
    fireEvent.click(screen.getByRole("menuitem", { name: "Ganti nama" }));
    const input = screen.getByLabelText("Nama preset");
    fireEvent.change(input, { target: { value: "Rusak Lama" } });
    fireEvent.submit(input.closest("form") as HTMLFormElement);
    await screen.findByRole("button", { name: "Menu preset Rusak Lama" });
    expect(screen.getByText("Huruf 'Hilang' tidak tersedia lagi.")).toBeInTheDocument();

    await openMenu("Rusak Lama");
    fireEvent.click(screen.getByRole("menuitem", { name: "Hapus" }));
    fireEvent.click(screen.getByRole("button", { name: "Hapus" }));
    await waitFor(() => expect(capsule()).toHaveTextContent('Preset "Rusak Lama" dihapus.'));
    expect(screen.queryByRole("button", { name: "Menu preset Rusak Lama" })).not.toBeInTheDocument();
  });

  it("management stays available while the clip is locked", async () => {
    renderGallery({ locked: true });
    const tile = await screen.findByRole("button", {
      name: "Terapkan preset Gaya Kanal: Preset buatan sendiri.",
    });
    expect(tile).toBeDisabled();
    const menuBtn = screen.getByRole("button", { name: "Menu preset Gaya Kanal" });
    expect(menuBtn).not.toBeDisabled();
    fireEvent.click(menuBtn);
    expect(screen.getByRole("menuitem", { name: "Hapus" })).not.toBeDisabled();
  });
});
