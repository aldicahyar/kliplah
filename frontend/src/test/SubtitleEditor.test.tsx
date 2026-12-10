import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ClipPatch, ClipWithStyleOut, SubtitleLine } from "../api/clips";
import { SubtitleEditor } from "../components/SubtitleEditor";

function makeClip(
  subtitles: SubtitleLine[],
  overrides: Partial<ClipWithStyleOut> = {},
): ClipWithStyleOut {
  return {
    id: "clip-1",
    project_id: "proj-1",
    kind: "single",
    origin: "ai",
    rank: 1,
    score: 90,
    llm_score: 88,
    heatmap_bonus: 2,
    signal_bonus: 0,
    category: "kontras",
    reason: "Alasan",
    pieces: [{ project_id: "proj-1", start: 0, end: 10 }],
    layout_segments: [],
    style_override: {},
    style: null,
    overlays: [],
    hook_text: "Hook",
    hook_options: ["Hook"],
    subtitles,
    captions: {},
    platform_uploads: {},
    status: "ready",
    needs_rerender: false,
    output_path: null,
    created_at: "2026-12-09T00:00:00Z",
    updated_at: "2026-12-09T00:00:00Z",
    materials_status: "idle",
    materials_stale: false,
    active_render_job: null,
    effective_style: { subtitle: { enabled: true } },
    ...overrides,
  };
}

function setup(
  clip: ClipWithStyleOut,
  opts: { locked?: boolean; playerTime?: number; language?: string | null } = {},
) {
  const patches: ClipPatch[] = [];
  const seek = vi.fn();
  let currentClip = clip;
  const enqueue = vi.fn(async (build: (latest: ClipWithStyleOut) => ClipPatch | null) => {
    const patch = build(currentClip);
    if (patch) {
      patches.push(patch);
      currentClip = { ...currentClip, ...patch } as ClipWithStyleOut;
    }
    return currentClip;
  });

  const utils = render(
    <SubtitleEditor
      clip={clip}
      locked={opts.locked ?? false}
      enqueue={enqueue}
      playerTime={opts.playerTime ?? 0}
      playerPlaying={false}
      seek={seek}
      language={opts.language ?? "id"}
    />,
  );
  return { ...utils, patches, seek, enqueue };
}

describe("SubtitleEditor (V11a)", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("saves text on blur and on Enter, and Esc restores saved text", async () => {
    const user = userEvent.setup();
    const clip = makeClip([
      { id: 0, start: 0.5, end: 2.0, text: "Halo dunia", edited: false, source: "whisper", words: [] },
    ]);
    const { patches } = setup(clip);

    const input = screen.getByLabelText("Teks baris 1") as HTMLInputElement;
    await user.clear(input);
    await user.type(input, "Halo semua{Enter}");
    expect(patches).toHaveLength(1);
    expect(patches[0].subtitles?.[0].text).toBe("Halo semua");

    await user.clear(input);
    await user.type(input, "Batal ketik{Escape}");
    expect(input.value).toBe("Halo dunia");
    expect(patches).toHaveLength(1);

    await user.clear(input);
    await user.type(input, "Blur simpan");
    fireEvent.blur(input);
    expect(patches).toHaveLength(2);
    expect(patches[1].subtitles?.[0].text).toBe("Blur simpan");
  });

  it("failed save puts the saved text back in the input (spec 5.5)", async () => {
    const user = userEvent.setup();
    const clip = makeClip([
      { id: 0, start: 0.5, end: 2.0, text: "Halo dunia", edited: false, source: "whisper", words: [] },
    ]);
    const enqueue = vi.fn(async (build: (latest: ClipWithStyleOut) => ClipPatch | null) => {
      build(clip);
      return null; // the queue reports failure with null
    });
    render(
      <SubtitleEditor clip={clip} locked={false} enqueue={enqueue} playerTime={0} seek={vi.fn()} language="id" />,
    );
    const input = screen.getByLabelText("Teks baris 1") as HTMLInputElement;
    await user.clear(input);
    await user.type(input, "Ditolak server");
    await user.keyboard("{Enter}");
    await act(async () => {});
    expect(enqueue).toHaveBeenCalledTimes(1);
    expect(input.value).toBe("Halo dunia");
  });

  it("a save response for one line keeps what is being typed in another line", async () => {
    const user = userEvent.setup();
    const lines: SubtitleLine[] = [
      { id: 0, start: 0.5, end: 2.0, text: "Satu", edited: false, source: "whisper", words: [] },
      { id: 1, start: 2.0, end: 3.5, text: "Dua", edited: false, source: "whisper", words: [] },
    ];
    const clip = makeClip(lines);
    const enqueue = vi.fn(async () => clip);
    const props = { locked: false, enqueue, playerTime: 0, seek: vi.fn(), language: "id" };
    const { rerender } = render(<SubtitleEditor clip={clip} {...props} />);

    const second = screen.getByLabelText("Teks baris 2") as HTMLInputElement;
    await user.clear(second);
    await user.type(second, "Dua belum disimpan");

    const saved = makeClip([{ ...lines[0], text: "Satu baru", edited: true }, lines[1]]);
    rerender(<SubtitleEditor clip={saved} {...props} />);

    expect((screen.getByLabelText("Teks baris 1") as HTMLInputElement).value).toBe("Satu baru");
    expect((screen.getByLabelText("Teks baris 2") as HTMLInputElement).value).toBe("Dua belum disimpan");
  });

  it("rejects empty text with message and no PATCH", async () => {
    const user = userEvent.setup();
    const clip = makeClip([
      { id: 0, start: 0.5, end: 2.0, text: "Halo dunia", edited: false, source: "whisper", words: [] },
    ]);
    const { patches } = setup(clip);

    const input = screen.getByLabelText("Teks baris 1") as HTMLInputElement;
    await user.clear(input);
    await user.keyboard("{Enter}");

    expect(
      screen.getByText("Teks baris tidak boleh kosong. Pakai Hapus baris bila ingin membuangnya."),
    ).toBeInTheDocument();
    expect(input.value).toBe("Halo dunia");
    expect(patches).toHaveLength(0);
  });

  it("nudge buttons move 0.1 s and disable at neighbour, Awal di sini uses player time", async () => {
    const user = userEvent.setup();
    const clip = makeClip([
      { id: 0, start: 0.0, end: 1.0, text: "Satu", edited: false, source: "whisper", words: [] },
      { id: 1, start: 1.0, end: 2.5, text: "Dua", edited: false, source: "whisper", words: [] },
    ]);
    const { patches } = setup(clip, { playerTime: 1.5 });

    const startMinusRow2 = screen.getByLabelText("Geser awal baris 2 mundur 0,1 detik");
    expect(startMinusRow2).toBeDisabled();

    const endPlusRow1 = screen.getByLabelText("Geser akhir baris 1 maju 0,1 detik");
    expect(endPlusRow1).toBeDisabled();

    const endPlusRow2 = screen.getByLabelText("Geser akhir baris 2 maju 0,1 detik");
    await user.click(endPlusRow2);
    expect(patches[0].subtitles?.[1].end).toBe(2.6);

    const startHereRow2 = screen.getAllByRole("button", { name: "Awal di sini" })[1];
    await user.click(startHereRow2);
    expect(patches[1].subtitles?.[1].start).toBe(1.5);
  });

  it("click row seeks player to line start", async () => {
    const user = userEvent.setup();
    const clip = makeClip([
      { id: 0, start: 1.25, end: 2.5, text: "Klik saya", edited: false, source: "whisper", words: [] },
    ]);
    const { seek } = setup(clip);

    await user.click(screen.getByText("00:01,25"));
    expect(seek).toHaveBeenCalledWith(1.25);
  });

  it("split at cursor sends two lines with split words, and merge with next", async () => {
    const user = userEvent.setup();
    const clip = makeClip([
      {
        id: 0,
        start: 0,
        end: 1.0,
        text: "halo semua orang",
        edited: false,
        source: "whisper",
        words: [
          { w: "halo", start: 0, end: 0.3, approx: false },
          { w: "semua", start: 0.4, end: 0.7, approx: false },
          { w: "orang", start: 0.8, end: 1.0, approx: false },
        ],
      },
      {
        id: 1,
        start: 1.2,
        end: 2.0,
        text: "baris dua",
        edited: false,
        source: "whisper",
        words: [],
      },
    ]);
    const { patches } = setup(clip);

    const input = screen.getByLabelText("Teks baris 1") as HTMLInputElement;
    input.setSelectionRange(5, 5);
    await user.click(screen.getAllByRole("button", { name: "Pisah di kursor" })[0]);

    expect(patches[0].subtitles).toHaveLength(3);
    expect(patches[0].subtitles?.[0].text).toBe("halo");
    expect(patches[0].subtitles?.[1].text).toBe("semua orang");
    expect(patches[0].subtitles?.[1].words).toHaveLength(2);

    await user.click(screen.getAllByRole("button", { name: "Gabung dengan berikutnya" })[0]);
    expect(patches[1].subtitles).toHaveLength(2);
    expect(patches[1].subtitles?.[0].text).toBe("halo semua orang");
  });

  it("delete shows Urungkan for 6 s and restores", async () => {
    vi.useFakeTimers();
    const clip = makeClip([
      { id: 0, start: 0, end: 1, text: "Satu", edited: false, source: "whisper", words: [] },
      { id: 1, start: 1, end: 2, text: "Dua", edited: false, source: "whisper", words: [] },
    ]);
    const { patches } = setup(clip);

    fireEvent.click(screen.getAllByRole("button", { name: "Hapus baris" })[0]);
    expect(patches[0].subtitles).toHaveLength(1);
    expect(screen.getByText("Baris dihapus.")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Urungkan" }));
    expect(patches[1].subtitles).toHaveLength(2);

    fireEvent.click(screen.getAllByRole("button", { name: "Hapus baris" })[0]);
    expect(screen.getByText("Baris dihapus.")).toBeInTheDocument();
    act(() => {
      vi.advanceTimersByTime(6100);
    });
    expect(screen.queryByText("Baris dihapus.")).not.toBeInTheDocument();
  });

  it("find and replace replaces whole words only and offers Urungkan", async () => {
    const user = userEvent.setup();
    const clip = makeClip([
      { id: 0, start: 0, end: 1, text: "Budi pergi", edited: false, source: "whisper", words: [] },
      { id: 1, start: 1, end: 2, text: "Budiman datang", edited: false, source: "whisper", words: [] },
    ]);
    const { patches } = setup(clip);

    await user.type(screen.getByLabelText("Cari kata"), "budi");
    await user.type(screen.getByLabelText("Ganti dengan"), "Andi");

    const replaceBtn = screen.getByRole("button", { name: "Ganti semua (1)" });
    await user.click(replaceBtn);

    expect(patches[0].subtitles?.[0].text).toBe("Andi pergi");
    expect(patches[0].subtitles?.[1].text).toBe("Budiman datang");
    expect(screen.getByText("1 baris diubah.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Urungkan" })).toBeInTheDocument();
  });

  it("shows disunting marker, translated original, and subtitle disabled note", () => {
    const clip = makeClip(
      [
        {
          id: 0,
          start: 0,
          end: 1,
          text: "Halo dunia",
          edited: true,
          source: "translated",
          text_original: "Hello world",
          words: [],
        },
      ],
      { effective_style: { subtitle: { enabled: false } } },
    );
    setup(clip);

    expect(screen.getByText("disunting")).toBeInTheDocument();
    expect(screen.getByText("Hello world")).toBeInTheDocument();
    expect(
      screen.getByText("Subtitel sedang dimatikan di Gaya; perubahan baru terlihat bila dinyalakan."),
    ).toBeInTheDocument();
  });

  it("disables all inputs when locked", () => {
    const clip = makeClip([
      { id: 0, start: 0, end: 1, text: "Satu", edited: false, source: "whisper", words: [] },
    ]);
    setup(clip, { locked: true });

    expect(screen.getByLabelText("Teks baris 1")).toBeDisabled();
    expect(screen.getByLabelText("Cari kata")).toBeDisabled();
    expect(screen.getByRole("button", { name: "Hapus baris" })).toBeDisabled();
  });
});
