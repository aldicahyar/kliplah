import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_AUDIO, MAX_SFX, type ClipAudio } from "../editor/audio/clipAudio";
import type { SoundCatalog, SoundInfo } from "../editor/audio/soundCatalog";
import { useSoundAudition } from "../editor/audio/useSoundAudition";
import { formatSeconds, encodeSfxDrag, parseSfxDrag } from "../editor/audio/audioUi";
import { AudioLibrary } from "../editor/library/AudioLibrary";
import { parseEditorCategory } from "../editor/library/EditorLibrary";
import type { DocContext, EditDoc } from "../editor/doc";
import { NoticeProvider } from "../components/notice/NoticeProvider";
import { capsule } from "./noticeHarness";

function makeSound(overrides: Partial<SoundInfo> = {}): SoundInfo {
  return {
    key: "builtin:whoosh",
    source: "builtin",
    id: "whoosh",
    kind: "sfx",
    name: "Whoosh",
    duration: 0.5,
    url: "/api/system/sfx/whoosh.flac",
    hidden: false,
    ...overrides,
  };
}

function makeCatalog(overrides: Partial<SoundCatalog> = {}): SoundCatalog {
  const list = overrides.list ?? [
    makeSound(),
    makeSound({ key: "asset:u1", source: "asset", id: "u1", kind: "sfx", name: "Meme Lucu", duration: 2.3, url: "/api/assets/u1" }),
    makeSound({ key: "asset:h1", source: "asset", id: "h1", kind: "sfx", name: "Tersembunyi", duration: 1, url: "/api/assets/h1", hidden: true }),
    makeSound({ key: "asset:m1", source: "asset", id: "m1", kind: "music", name: "Lagu Santai", duration: 60, url: "/api/assets/m1" }),
    makeSound({ key: "asset:m2", source: "asset", id: "m2", kind: "music", name: "Lagu Cepat", duration: 90, url: "/api/assets/m2" }),
  ];
  return {
    status: "ready",
    list,
    find: (k) => list.find((s) => s.key === k) ?? null,
    retry: vi.fn(),
    ...overrides,
  };
}

function makeDoc(audio: ClipAudio = DEFAULT_AUDIO): EditDoc {
  return {
    aspect: "9:16",
    source_label_on: false,
    source_credit_on: false,
    cover: null,
    bumpers: null,
    pieces: [{ project_id: "p1", start: 0, end: 20 }],
    hook_text: "Hook",
    hook_marks: [],
    subtitles: [],
    overlays: [],
    layout_segments: [{ piece_index: 0, user_override: false, start: 0, end: 20, layout: "fit_blur", params: {} }],
    effects: [],
    audio,
    style: {},
  };
}

const CTX: DocContext = { duration: 20, language: "id", boundaries: [], hasFacecam: false, autoLayout: null };

function renderAudioLib(opts: {
  catalog?: SoundCatalog;
  doc?: EditDoc;
  playerTime?: number;
  locked?: boolean;
  dispatch?: ReturnType<typeof vi.fn>;
  onSelect?: ReturnType<typeof vi.fn>;
  audition?: { playingKey: string | null; toggle: ReturnType<typeof vi.fn> };
} = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const dispatch = opts.dispatch ?? vi.fn();
  const onSelect = opts.onSelect ?? vi.fn();
  const audition = opts.audition ?? { playingKey: null, toggle: vi.fn() };
  const wrapper = ({ children }: { children: ReactNode }) => (
    <NoticeProvider>
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    </NoticeProvider>
  );
  const res = render(
    <AudioLibrary
      doc={opts.doc ?? makeDoc()}
      ctx={CTX}
      locked={opts.locked ?? false}
      playerTime={opts.playerTime ?? 7.63}
      dispatch={dispatch}
      onSelect={onSelect}
      sounds={opts.catalog ?? makeCatalog()}
      audition={audition}
    />,
    { wrapper },
  );
  return { ...res, dispatch, onSelect, audition };
}

describe("audioUi and category parsing", () => {
  it("parses audio category, formats seconds with comma, and round-trips sfx drag payload", () => {
    expect(parseEditorCategory("audio")).toBe("audio");
    expect(formatSeconds(0.5)).toBe("0,5 dtk");
    const encoded = encodeSfxDrag(makeSound());
    expect(parseSfxDrag(encoded)).toEqual({ source: "builtin", soundId: "whoosh" });
    expect(parseSfxDrag("bad-json")).toBeNull();
  });
});

describe("AudioLibrary", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("handles loading, error with retry, empty uploads, and empty search results", () => {
    const retry = vi.fn();
    const { rerender } = renderAudioLib({ catalog: makeCatalog({ status: "loading", list: [] }) });
    expect(screen.getByText("Memuat pustaka audio...")).toBeInTheDocument();

    const client = new QueryClient();
    rerender(
      <QueryClientProvider client={client}>
        <AudioLibrary
          doc={makeDoc()}
          ctx={CTX}
          locked={false}
          playerTime={0}
          dispatch={vi.fn()}
          onSelect={vi.fn()}
          sounds={makeCatalog({ status: "error", list: [], retry })}
          audition={{ playingKey: null, toggle: vi.fn() }}
        />
      </QueryClientProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Coba lagi" }));
    expect(retry).toHaveBeenCalledTimes(1);

    rerender(
      <QueryClientProvider client={client}>
        <AudioLibrary
          doc={makeDoc()}
          ctx={CTX}
          locked={false}
          playerTime={0}
          dispatch={vi.fn()}
          onSelect={vi.fn()}
          sounds={makeCatalog({ status: "ready", list: [makeSound()] })}
          audition={{ playingKey: null, toggle: vi.fn() }}
        />
      </QueryClientProvider>,
    );
    expect(screen.getByText("Belum ada unggahan.")).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("Cari nama"), { target: { value: "zzzz" } });
    expect(screen.getByText("Tidak ada yang cocok.")).toBeInTheDocument();
  });

  it("filters case-insensitively across uploads and builtins, hides hidden assets, and adds SFX rounded to 0.1 s", () => {
    const { dispatch, onSelect } = renderAudioLib({ playerTime: 7.63 });
    expect(screen.queryByText("Tersembunyi")).not.toBeInTheDocument();
    expect(screen.getByText("Meme Lucu")).toBeInTheDocument();
    expect(screen.getByText("Whoosh")).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("Cari nama"), { target: { value: "WHOO" } });
    expect(screen.queryByText("Meme Lucu")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Tambah Whoosh/i }));
    expect(dispatch).toHaveBeenCalledWith(
      expect.objectContaining({ type: "addSfx", source: "builtin", soundId: "whoosh", t: 7.63 }),
    );
    expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ kind: "sfx" }));
  });

  it("switches to Musik subtab and shows Pakai then Ganti", () => {
    const dispatch = vi.fn();
    const { unmount } = renderAudioLib({ dispatch });
    fireEvent.click(screen.getByRole("tab", { name: "Musik" }));
    fireEvent.click(screen.getByRole("button", { name: /Pakai Lagu Santai/i }));
    expect(dispatch).toHaveBeenCalledWith({ type: "setMusic", assetId: "m1" });
    unmount();

    renderAudioLib({
      dispatch,
      doc: makeDoc({
        ...DEFAULT_AUDIO,
        music: { asset_id: "m1", start: 2, end: 12, offset: 4, fade_in: 1, fade_out: 2, auto_level: false },
      }),
    });
    fireEvent.click(screen.getByRole("tab", { name: "Musik" }));
    expect(screen.getByRole("button", { name: /Ganti Lagu Cepat/i })).toBeInTheDocument();
  });

  it("uploads multiple files sequentially with partial failure and shows progress", async () => {
    let callIdx = 0;
    let resolveSecond: ((r: Response) => void) | null = null;
    vi.stubGlobal(
      "fetch",
      vi.fn(() => {
        callIdx += 1;
        if (callIdx === 2) {
          return new Promise<Response>((resolve) => {
            resolveSecond = resolve;
          });
        }
        return Promise.resolve(
          new Response(JSON.stringify({ id: `id-${callIdx}`, type: "sfx", url: `/a/${callIdx}`, hidden: false }), {
            status: 201,
            headers: { "Content-Type": "application/json" },
          }),
        );
      }),
    );

    renderAudioLib();
    const input = screen.getByLabelText("Unggah efek suara");
    const files = [
      new File(["a"], "a.mp3", { type: "audio/mpeg" }),
      new File(["b"], "rusak.mp3", { type: "audio/mpeg" }),
      new File(["c"], "c.mp3", { type: "audio/mpeg" }),
    ];
    fireEvent.change(input, { target: { files } });

    await waitFor(() => expect(screen.getByText("Mengunggah 2 dari 3...")).toBeInTheDocument());
    await act(async () => {
      resolveSecond?.(
        new Response(JSON.stringify({ error: { code: "BAD", message: "Berkas ini tidak berisi suara." } }), {
          status: 422,
          headers: { "Content-Type": "application/json" },
        }),
      );
    });

    await waitFor(() => expect(capsule()).toHaveTextContent("2 berkas ditambahkan."));
    expect(screen.getByText(/rusak\.mp3.*Berkas ini tidak berisi suara\./)).toBeInTheDocument();
  });

  it("confirms delete inline and disables edit actions when locked or SFX cap reached", async () => {
    const fetchMock = vi.fn(async () => new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", fetchMock);
    const first = renderAudioLib();
    fireEvent.click(screen.getByRole("button", { name: "Hapus Meme Lucu" }));
    expect(screen.getByText("Hapus dari pustaka? Klip yang sudah memakainya tidak berubah.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Ya, hapus" }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith("/api/assets/u1", expect.objectContaining({ method: "DELETE" })));
    first.unmount();

    const fullSfx = Array.from({ length: MAX_SFX }, (_, i) => ({
      id: `s-${i}`,
      source: "builtin" as const,
      sound_id: "whoosh",
      start: i * 0.1,
      volume: 100,
      auto: false,
    }));
    const second = renderAudioLib({ doc: makeDoc({ ...DEFAULT_AUDIO, sfx: fullSfx }) });
    expect(screen.getByText("Batas 60 efek suara per klip.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Tambah Whoosh/i })).toBeDisabled();
    second.unmount();

    renderAudioLib({ locked: true });
    expect(screen.getByRole("button", { name: /Tambah Whoosh/i })).toBeDisabled();
  });
});

describe("useSoundAudition", () => {
  const created: Array<{ src: string; pause: ReturnType<typeof vi.fn>; play: ReturnType<typeof vi.fn>; volume: number }> = [];

  beforeEach(() => {
    created.length = 0;
    vi.stubGlobal(
      "Audio",
      vi.fn(() => {
        const inst = {
          src: "",
          volume: 1,
          currentTime: 0,
          play: vi.fn(() => Promise.resolve()),
          pause: vi.fn(),
          addEventListener: vi.fn(),
          removeEventListener: vi.fn(),
        };
        created.push(inst);
        return inst;
      }),
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("stops previous sound, pauses clip, stops when clip starts playing, and stops on unmount", () => {
    const pauseClip = vi.fn();
    const { result, rerender, unmount } = renderHook(
      ({ clipPlaying }) =>
        useSoundAudition({
          prefs: { volume: 0.6, muted: false, rate: 1 },
          clipPlaying,
          pauseClip,
        }),
      { initialProps: { clipPlaying: false } },
    );

    const s1 = makeSound({ key: "builtin:whoosh", url: "/w.flac" });
    const s2 = makeSound({ key: "builtin:pop", id: "pop", url: "/p.flac" });
    act(() => result.current.toggle(s1));
    expect(pauseClip).toHaveBeenCalledTimes(1);
    expect(result.current.playingKey).toBe("builtin:whoosh");
    expect(created[0].volume).toBe(0.6);

    act(() => result.current.toggle(s2));
    expect(created[0].pause).toHaveBeenCalled();
    expect(result.current.playingKey).toBe("builtin:pop");

    rerender({ clipPlaying: true });
    expect(result.current.playingKey).toBeNull();

    unmount();
    expect(created[0].pause).toHaveBeenCalled();
  });
});
