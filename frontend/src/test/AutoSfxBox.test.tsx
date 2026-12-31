import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { DEFAULT_AUDIO, type ClipAudio } from "../editor/audio/clipAudio";
import type { SoundCatalog } from "../editor/audio/soundCatalog";
import type { DocContext, EditDoc } from "../editor/doc";
import { AutoSfxBox } from "../editor/library/AutoSfxBox";
import { NoticeProvider } from "../components/notice/NoticeProvider";
import { capsule } from "./noticeHarness";

const CTX: DocContext = { duration: 20, language: "id", boundaries: [], hasFacecam: false, autoLayout: null };

const CATALOG: SoundCatalog = {
  status: "ready",
  list: [
    { key: "builtin:whoosh", source: "builtin", id: "whoosh", kind: "sfx", name: "Whoosh", duration: 0.5, url: "/w.flac", hidden: false },
    { key: "builtin:ding", source: "builtin", id: "ding", kind: "sfx", name: "Ding", duration: 0.5, url: "/d.flac", hidden: false },
    { key: "builtin:pop", source: "builtin", id: "pop", kind: "sfx", name: "Pop", duration: 0.3, url: "/p.flac", hidden: false },
  ],
  find: (k) => CATALOG.list.find((s) => s.key === k) ?? null,
  retry: vi.fn(),
};

function makeDoc(audio: ClipAudio, subtitles = [{ id: 1, start: 4, end: 6, text: "ada 3 pesawat" }]): EditDoc {
  return {
    aspect: "9:16",
    source_label_on: false,
    source_credit_on: false,
    cover: null,
    bumpers: null,
    pieces: [{ project_id: "p1", start: 0, end: 20 }],
    hook_text: "Pesawat hebat",
    hook_marks: [],
    subtitles,
    overlays: [],
    layout_segments: [{ piece_index: 0, user_override: false, start: 0, end: 20, layout: "fit_blur", params: {} }],
    effects: [],
    audio,
    style: { hook: { enabled: true } },
  };
}

describe("AutoSfxBox", () => {
  it("defaults to Sedang, dispatches one replaceAutoSfx, disables remove when none, and shows all three spec messages", () => {
    const dispatch = vi.fn();
    const { rerender } = render(
      <AutoSfxBox
        doc={makeDoc({ ...DEFAULT_AUDIO })}
        ctx={CTX}
        locked={false}
        sounds={CATALOG}
        dispatch={dispatch}
      />,
      { wrapper: NoticeProvider },
    );
    expect(screen.getByRole("button", { name: "Sedang" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "Hapus otomatis" })).toBeDisabled();

    fireEvent.click(screen.getByRole("button", { name: "Pasang" }));
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({ type: "replaceAutoSfx" }));
    expect(capsule()).toHaveTextContent("2 efek dipasang. Efek yang Anda pasang atau ubah sendiri tidak disentuh.");

    // No free room
    rerender(
      <AutoSfxBox
        doc={makeDoc({
          ...DEFAULT_AUDIO,
          sfx: [{ id: "m1", source: "builtin", sound_id: "pop", start: 0, volume: 100, auto: false }],
        }, [])}
        ctx={CTX}
        locked={false}
        sounds={CATALOG}
        dispatch={dispatch}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Pasang" }));
    expect(
      screen.getByText("Tidak ada tempat kosong untuk kepadatan ini. Pilih yang lebih ramai atau hapus sebagian efek."),
    ).toBeInTheDocument();

    // No matching candidates
    rerender(
      <AutoSfxBox
        doc={{ ...makeDoc({ ...DEFAULT_AUDIO }, []), hook_text: "" }}
        ctx={CTX}
        locked={false}
        sounds={CATALOG}
        dispatch={dispatch}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Pasang" }));
    expect(screen.getByText("Tidak ada angka atau kata hook yang cocok di klip ini.")).toBeInTheDocument();
  });
});
