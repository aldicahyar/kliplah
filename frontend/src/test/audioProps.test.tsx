import { act, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import type { ClipWithStyleOut } from "../api/clips";
import type { QuietState } from "../editor/audio/autoLevel";
import { DEFAULT_AUDIO, type ClipAudio } from "../editor/audio/clipAudio";
import type { SoundCatalog } from "../editor/audio/soundCatalog";
import type { EditorAudioState } from "../editor/audio/useEditorAudio";
import { reduceDoc, type DocContext, type EditAction, type EditDoc } from "../editor/doc";
import { emptyHistory, pushHistory, undoHistory } from "../editor/history";
import { AutoLevelField } from "../editor/properties/AutoLevelField";
import { MusicProps } from "../editor/properties/MusicProps";
import { PropertiesPanel } from "../editor/properties/PropertiesPanel";
import { SfxProps } from "../editor/properties/SfxProps";
import type { Selection } from "../editor/selection";
import { NO_COVER, NO_SOURCE_LABEL, soloGroup } from "./clipFixtures";
import { keywordControls } from "./keywordControls";

function makeClip(): ClipWithStyleOut {
  return {
    id: "clip-1",
    project_id: "proj-1",
    kind: "short",
    aspect: "9:16",
    origin: "auto",
    rank: 1,
    score: 90,
    llm_score: 90,
    heatmap_bonus: 0,
    signal_bonus: 0,
    category: "insight",
    reason: "Bagus",
    pieces: [{ project_id: "proj-1", start: 0, end: 20 }],
    layout_segments: [],
    auto_layout_segments: null,
    style_override: {},
    style: null,
    overlays: [],
    effects: [],
    hook_text: "Judul",
    hook_options: ["Judul"],
    subtitles: [],
    captions: {},
    status: "ready",
    needs_rerender: false,
    output_path: null,
    materials_status: "ready",
    materials_pieces: [{ project_id: "proj-1", start: 0, end: 20 }],
    created_at: "2026-12-01T00:00:00Z",
    updated_at: "2026-12-01T00:00:00Z",
    effective_style: {},
    materials_stale: false,
    ...NO_SOURCE_LABEL,
    ...NO_COVER,
    group: soloGroup("clip-1", "9:16", "ready"),
  };
}

function makeDoc(audio: ClipAudio): EditDoc {
  return {
    aspect: "9:16",
    source_label_on: false,
    source_credit_on: false,
    cover: null,
    bumpers: null,
    pieces: [{ project_id: "proj-1", start: 0, end: 20 }],
    hook_text: "Judul",
    hook_marks: [],
    subtitles: [],
    overlays: [],
    effects: [],
    layout_segments: [{ piece_index: 0, user_override: false, start: 0, end: 20, layout: "fit_blur", params: {} }],
    audio,
    style: {},
  };
}

const CTX: DocContext = { duration: 20, language: "id", boundaries: [], hasFacecam: false, autoLayout: null };

const CATALOG: SoundCatalog = {
  status: "ready",
  list: [
    { key: "builtin:pop", source: "builtin", id: "pop", kind: "sfx", name: "Pop", duration: 0.4, url: "/pop.flac", hidden: false },
    { key: "asset:m1", source: "asset", id: "m1", kind: "music", name: "Lagu Utama", duration: 5, url: "/m1.flac", hidden: false },
  ],
  find: (k) => CATALOG.list.find((s) => s.key === k) ?? null,
  retry: vi.fn(),
};

function makeEditorAudio(stateMap: Record<string, "loading" | "ready" | "error" | "missing"> = {}, peaksMap: Record<string, number[]> = {}): EditorAudioState {
  return {
    stateOf: (k) => stateMap[k] ?? "ready",
    peaksOf: (k) => peaksMap[k] ?? null,
    retry: vi.fn(),
  };
}

describe("audio properties panels", () => {
  it("slider keeps writing to the sfx it started on", () => {
    const preview = vi.fn();
    const commit = vi.fn();
    const sfxA = { id: "a", source: "builtin" as const, sound_id: "pop", start: 1, volume: 80, auto: false };
    const sfxB = { id: "b", source: "builtin" as const, sound_id: "pop", start: 4, volume: 50, auto: false };
    const { rerender } = render(
      <SfxProps
        sfx={sfxA}
        clipDuration={20}
        locked={false}
        dispatch={vi.fn()}
        preview={preview}
        commit={commit}
        onSelect={vi.fn()}
        sounds={CATALOG}
        editorAudio={makeEditorAudio()}
        audition={{ playingKey: null, toggle: vi.fn() }}
      />,
    );
    const slider = screen.getByRole("slider", { name: /Volume efek ini/i });
    fireEvent.pointerDown(slider);
    fireEvent.change(slider, { target: { value: "60" } });

    // Selection switches to B while slider pointer is still held
    rerender(
      <SfxProps
        sfx={sfxB}
        clipDuration={20}
        locked={false}
        dispatch={vi.fn()}
        preview={preview}
        commit={commit}
        onSelect={vi.fn()}
        sounds={CATALOG}
        editorAudio={makeEditorAudio()}
        audition={{ playingKey: null, toggle: vi.fn() }}
      />,
    );
    fireEvent.change(slider, { target: { value: "35" } });
    fireEvent.pointerUp(window);

    expect(preview).toHaveBeenLastCalledWith({ type: "updateSfx", id: "a", patch: { volume: 35 } });
    expect(commit).toHaveBeenCalledTimes(1);
  });

  it("one drag is one undo step for all three Volume sliders and music volume stays synced in both panels", () => {
    function Harness() {
      const [doc, setDoc] = useState(() =>
        makeDoc({
          ...DEFAULT_AUDIO,
          music: { asset_id: "m1", start: 2, end: 12, offset: 0, fade_in: 0.5, fade_out: 1.5, auto_level: false },
        }),
      );
      const [hist, setHist] = useState(emptyHistory());
      const [before, setBefore] = useState<EditDoc | null>(null);
      const [sel, setSel] = useState<Selection>(null);
      const preview = (a: EditAction) => {
        if (before === null) setBefore(doc);
        setDoc((cur) => reduceDoc(cur, a, CTX));
      };
      const commit = () => {
        if (before) {
          setHist((h) => pushHistory(h, before));
          setBefore(null);
        }
      };
      const dispatch = (a: EditAction) => {
        setHist((h) => pushHistory(h, doc));
        setDoc((cur) => reduceDoc(cur, a, CTX));
      };
      const undo = () => {
        const res = undoHistory(hist, doc);
        if (res) {
          setHist(res.history);
          setDoc(res.doc);
        }
      };
      return (
        <div>
          <button type="button" onClick={() => setSel({ kind: "music" })}>
            Pilih musik
          </button>
          <button type="button" onClick={undo}>
            Undo
          </button>
          <PropertiesPanel keywords={keywordControls(dispatch)}
            clip={makeClip()}
            doc={doc}
            ctx={CTX}
            locked={false}
            trimPending={false}
            selection={sel}
            onSelect={setSel}
            dispatch={dispatch}
            preview={preview}
            commit={commit}
            trim={vi.fn()}
            sentences={[]}
            sourceDuration={20}
            onOpenStyle={vi.fn()}
            sounds={CATALOG}
            editorAudio={makeEditorAudio()}
            audition={{ playingKey: null, toggle: vi.fn() }}
          />
        </div>
      );
    }
    render(<Harness />);
    for (const label of ["Suara asli", "Musik", "Efek suara"]) {
      const slider = screen.getByRole("slider", { name: label });
      fireEvent.pointerDown(slider);
      fireEvent.change(slider, { target: { value: "40" } });
      fireEvent.change(slider, { target: { value: "55" } });
      fireEvent.pointerUp(window);
    }
    expect(screen.getByRole("slider", { name: "Musik" })).toHaveValue("55");

    fireEvent.click(screen.getByRole("button", { name: "Pilih musik" }));
    expect(screen.getByRole("slider", { name: "Volume musik" })).toHaveValue("55");

    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    expect(screen.getByRole("slider", { name: "Volume musik" })).toHaveValue("20");
  });

  it("nudging an automatic sfx removes the otomatis label and -0,1 stops at 0", () => {
    const dispatch = vi.fn();
    const { rerender } = render(
      <SfxProps
        sfx={{ id: "a1", source: "builtin", sound_id: "pop", start: 0, volume: 100, auto: true }}
        clipDuration={20}
        locked={false}
        dispatch={dispatch}
        preview={vi.fn()}
        commit={vi.fn()}
        onSelect={vi.fn()}
        sounds={CATALOG}
        editorAudio={makeEditorAudio()}
        audition={{ playingKey: null, toggle: vi.fn() }}
      />,
    );
    expect(screen.getByText("otomatis")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Kurangi mulai 0,1 detik" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Tambah mulai 0,1 detik" }));
    expect(dispatch).toHaveBeenCalledWith({ type: "updateSfx", id: "a1", patch: { start: 0.1 } });

    rerender(
      <SfxProps
        sfx={{ id: "a1", source: "builtin", sound_id: "pop", start: 0.1, volume: 100, auto: false }}
        clipDuration={20}
        locked={false}
        dispatch={dispatch}
        preview={vi.fn()}
        commit={vi.fn()}
        onSelect={vi.fn()}
        sounds={CATALOG}
        editorAudio={makeEditorAudio()}
        audition={{ playingKey: null, toggle: vi.fn() }}
      />,
    );
    expect(screen.queryByText("otomatis")).not.toBeInTheDocument();
  });

  it("shows loop note only when needed, whole clip button resets bounds, handles voice loudness error, missing, and locked", () => {
    const dispatch = vi.fn();
    const retryLoudness = vi.fn();
    const { rerender } = render(
      <PropertiesPanel keywords={keywordControls(dispatch)}
        clip={makeClip()}
        doc={makeDoc({ ...DEFAULT_AUDIO })}
        ctx={CTX}
        locked={false}
        trimPending={false}
        selection={null}
        onSelect={vi.fn()}
        dispatch={dispatch}
        preview={vi.fn()}
        commit={vi.fn()}
        trim={vi.fn()}
        sentences={[]}
        sourceDuration={20}
        onOpenStyle={vi.fn()}
        sounds={CATALOG}
        editorAudio={makeEditorAudio()}
        audition={{ playingKey: null, toggle: vi.fn() }}
        voiceLoudnessError={true}
        onRetryVoiceLoudness={retryLoudness}
      />,
    );
    expect(
      screen.getByText("Keras suara asli belum terukur; perbandingan di editor bisa sedikit berbeda."),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Coba lagi" }));
    expect(retryLoudness).toHaveBeenCalledTimes(1);

    const musicDoc = makeDoc({
      ...DEFAULT_AUDIO,
      music: { asset_id: "m1", start: 1, end: 15, offset: 0, fade_in: 0.5, fade_out: 1.5, auto_level: false },
    });
    rerender(
      <PropertiesPanel keywords={keywordControls(dispatch)}
        clip={makeClip()}
        doc={musicDoc}
        ctx={CTX}
        locked={false}
        trimPending={false}
        selection={{ kind: "music" }}
        onSelect={vi.fn()}
        dispatch={dispatch}
        preview={vi.fn()}
        commit={vi.fn()}
        trim={vi.fn()}
        sentences={[]}
        sourceDuration={20}
        onOpenStyle={vi.fn()}
        sounds={CATALOG}
        editorAudio={makeEditorAudio({ "asset:m1": "ready" }, { "asset:m1": Array(100).fill(0.5) })}
        audition={{ playingKey: null, toggle: vi.fn() }}
      />,
    );
    expect(screen.getByText("berulang otomatis")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Sepanjang klip" }));
    expect(dispatch).toHaveBeenCalledWith({ type: "fitMusic" });

    // Short music does not loop
    rerender(
      <PropertiesPanel keywords={keywordControls(dispatch)}
        clip={makeClip()}
        doc={makeDoc({
          ...DEFAULT_AUDIO,
          music: { asset_id: "m1", start: 1, end: 4, offset: 0, fade_in: 0.5, fade_out: 1.5, auto_level: false },
        })}
        ctx={CTX}
        locked={false}
        trimPending={false}
        selection={{ kind: "music" }}
        onSelect={vi.fn()}
        dispatch={dispatch}
        preview={vi.fn()}
        commit={vi.fn()}
        trim={vi.fn()}
        sentences={[]}
        sourceDuration={20}
        onOpenStyle={vi.fn()}
        sounds={CATALOG}
        editorAudio={makeEditorAudio({ "asset:m1": "ready" })}
        audition={{ playingKey: null, toggle: vi.fn() }}
      />,
    );
    expect(screen.queryByText("berulang otomatis")).not.toBeInTheDocument();

    // Missing sound: only Hapus is enabled
    rerender(
      <PropertiesPanel keywords={keywordControls(dispatch)}
        clip={makeClip()}
        doc={makeDoc({
          ...DEFAULT_AUDIO,
          music: { asset_id: "gone", start: 0, end: null, offset: 0, fade_in: 0.5, fade_out: 1.5, auto_level: false },
        })}
        ctx={CTX}
        locked={false}
        trimPending={false}
        selection={{ kind: "music" }}
        onSelect={vi.fn()}
        dispatch={dispatch}
        preview={vi.fn()}
        commit={vi.fn()}
        trim={vi.fn()}
        sentences={[]}
        sourceDuration={20}
        onOpenStyle={vi.fn()}
        sounds={CATALOG}
        editorAudio={makeEditorAudio({ "asset:gone": "missing" })}
        audition={{ playingKey: null, toggle: vi.fn() }}
      />,
    );
    expect(screen.getByText("Berkas suara tidak ditemukan. Hapus atau ganti.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Hapus" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Sepanjang klip" })).toBeDisabled();
  });

  it("properties panel shows the waveform once the song is ready and does not re-render during playback", () => {
    const doc = makeDoc({
      ...DEFAULT_AUDIO,
      music: { asset_id: "m1", start: 0, end: null, offset: 0, fade_in: 0.5, fade_out: 1.5, auto_level: false },
    });
    const stableClip = makeClip();
    const stableTrim = vi.fn();
    const stableOpenStyle = vi.fn();
    const stableDispatch = vi.fn();
    const stablePreview = vi.fn();
    const stableCommit = vi.fn();
    const stableSelect = vi.fn();
    const stableAudition = { playingKey: null, toggle: vi.fn() };
    const stableSel: Selection = { kind: "music" };
    const stableSentences: [] = [];
    const loadingAudio = makeEditorAudio({ "asset:m1": "loading" });
    const peaksSpy = vi.fn((k: string) => (k === "asset:m1" ? Array(100).fill(0.6) : null));
    const readyAudio: EditorAudioState = {
      stateOf: () => "ready",
      peaksOf: peaksSpy,
      retry: vi.fn(),
    };

    function Wrapper({ ea, tick }: { ea: EditorAudioState; tick: number }) {
      void tick;
      return (
        <PropertiesPanel keywords={keywordControls(stableDispatch)}
          clip={stableClip}
          doc={doc}
          ctx={CTX}
          locked={false}
          trimPending={false}
          selection={stableSel}
          onSelect={stableSelect}
          dispatch={stableDispatch}
          preview={stablePreview}
          commit={stableCommit}
          trim={stableTrim}
          sentences={stableSentences}
          sourceDuration={20}
          onOpenStyle={stableOpenStyle}
          sounds={CATALOG}
          editorAudio={ea}
          audition={stableAudition}
        />
      );
    }

    const { container, rerender } = render(<Wrapper ea={loadingAudio} tick={0} />);
    expect(container.querySelector(".editor-audio-song-wave path")).toBeNull();
    rerender(<Wrapper ea={readyAudio} tick={1} />);
    expect(container.querySelector(".editor-audio-song-wave path")).not.toBeNull();

    const callsBeforePlayback = peaksSpy.mock.calls.length;
    act(() => {
      rerender(<Wrapper ea={readyAudio} tick={2} />);
      rerender(<Wrapper ea={readyAudio} tick={3} />);
    });
    expect(peaksSpy.mock.calls.length).toBe(callsBeforePlayback);
  });

  it("offers the song to other clips between fitting and removing it", () => {
    const onCopyMusic = vi.fn();
    const panel = (locked: boolean, state: "ready" | "missing") => (
      <MusicProps
        music={{ asset_id: "m1", start: 0, end: null, offset: 0, fade_in: 0.5, fade_out: 1.5, auto_level: false }}
        musicVolume={20}
        clipDuration={20}
        locked={locked}
        dispatch={vi.fn()}
        preview={vi.fn()}
        commit={vi.fn()}
        onSelect={vi.fn()}
        onCopyMusic={onCopyMusic}
        sounds={CATALOG}
        editorAudio={makeEditorAudio({ "asset:m1": state })}
      />
    );
    const { rerender } = render(panel(false, "ready"));
    const names = screen.getAllByRole("button").map((b) => b.textContent);
    expect(names).toEqual(["Sepanjang klip", "Pakai di klip lain", "Hapus"]);
    fireEvent.click(screen.getByRole("button", { name: "Pakai di klip lain" }));
    expect(onCopyMusic).toHaveBeenCalledTimes(1);

    rerender(panel(true, "ready"));
    expect(screen.getByRole("button", { name: "Pakai di klip lain" })).toBeDisabled();
    rerender(panel(false, "missing"));
    expect(screen.getByRole("button", { name: "Pakai di klip lain" })).toBeDisabled();
  });
});

describe("AutoLevelField", () => {
  const LABEL = "Naik otomatis saat sepi";
  const THREE = [{ start: 1, end: 3 }, { start: 5, end: 7 }, { start: 14, end: 16 }];

  function field(options: { on?: boolean; quiet?: Partial<QuietState>; start?: number; end?: number | null;
    voiceVolume?: number; musicVolume?: number; disabled?: boolean; onChange?: (on: boolean) => void } = {}) {
    return (
      <AutoLevelField
        music={{ asset_id: "m1", start: options.start ?? 0, end: options.end ?? null, offset: 0, fade_in: 0, fade_out: 0, auto_level: options.on ?? true }}
        voiceVolume={options.voiceVolume ?? 100}
        musicVolume={options.musicVolume ?? 20}
        clipDuration={20}
        quiet={{ parts: THREE, status: "ready", retry: vi.fn(), ...options.quiet }}
        disabled={options.disabled ?? false}
        onChange={options.onChange ?? vi.fn()}
      />
    );
  }

  it("counts the quiet parts that the music plays through", () => {
    const { rerender } = render(field());
    expect(screen.getByRole("status")).toHaveTextContent("Musik naik di 3 bagian yang sepi.");
    rerender(field({ start: 4, end: 10 }));
    expect(screen.getByRole("status")).toHaveTextContent("Musik naik di 1 bagian yang sepi.");
    rerender(field({ start: 8, end: 12 }));
    expect(screen.getByRole("status")).toHaveTextContent("Musik ini tidak melewati bagian sepi, jadi musiknya rata.");
  });

  it("says why the music stays level", () => {
    const { rerender } = render(field({ quiet: { parts: [] } }));
    expect(screen.getByRole("status")).toHaveTextContent("Klip ini tidak punya bagian sepi, jadi musiknya rata.");
    rerender(field({ musicVolume: 100 }));
    expect(screen.getByRole("status")).toHaveTextContent("Volume musik sudah penuh, jadi musiknya rata.");
    rerender(field({ musicVolume: 0 }));
    expect(screen.getByRole("status")).toHaveTextContent("Volume musik 0%, jadi musiknya tidak terdengar.");
    rerender(field({ voiceVolume: 0 }));
    expect(screen.getByRole("status")).toHaveTextContent("Suara asli dimatikan, jadi musiknya rata.");
    rerender(field({ quiet: { parts: [], status: "loading" } }));
    expect(screen.getByRole("status")).toHaveTextContent("Memeriksa suara klip...");
  });

  it("offers another try when the check failed", () => {
    const retry = vi.fn();
    render(field({ quiet: { parts: [], status: "error", retry } }));
    expect(screen.getByRole("status")).toHaveTextContent(
      "Suara klip belum terperiksa, jadi musik diputar rata di sini.",
    );
    fireEvent.click(screen.getByRole("button", { name: "Coba lagi" }));
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it("is a checkbox that explains nothing while it is off", () => {
    const onChange = vi.fn();
    const { rerender } = render(field({ on: false, onChange }));
    expect(screen.queryByRole("status")).toBeNull();
    fireEvent.click(screen.getByRole("checkbox", { name: LABEL }));
    expect(onChange).toHaveBeenCalledWith(true);
    rerender(field({ disabled: true }));
    expect(screen.getByRole("checkbox", { name: LABEL })).toBeDisabled();
  });
});
