import { screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SubtitleLine } from "../api/clips";
import { DEFAULT_AUDIO } from "../editor/audio/clipAudio";
import type { DocContext, EditDoc } from "../editor/doc";
import { EditorLibrary } from "../editor/library/EditorLibrary";
import { EditorStage } from "../editor/stage/EditorStage";
import type { UseClipPlaybackResult } from "../lib/useClipPlayback";
import { openPicker, renderWithClient } from "./animationPickerHelpers";
import { keywordControls } from "./keywordControls";

type LanguageMode = "target" | "bilingual" | "original";

const TRANSLATED: SubtitleLine = {
  id: 1,
  start: 0,
  end: 2,
  text: "Rahasia sukses",
  source: "translated",
  text_original: null,
  words: [],
};
const UNTRANSLATED: SubtitleLine = {
  id: 1,
  start: 0,
  end: 1.5,
  text: "成功の秘密",
  source: "whisper",
  words: [
    { w: "成功", start: 0, end: 0.5 },
    { w: "の", start: 0.5, end: 1 },
    { w: "秘密", start: 1, end: 1.5 },
  ],
};

function makeDoc(line: SubtitleLine, languageMode: LanguageMode, animation: "none" | "word"): EditDoc {
  return {
    aspect: "9:16",
    pieces: [{ project_id: "p1", start: 0, end: 10 }],
    hook_text: "",
    hook_marks: [],
    subtitles: [line],
    overlays: [],
    effects: [],
    audio: DEFAULT_AUDIO,
    source_label_on: false,
    source_credit_on: false,
    cover: null,
    bumpers: null,
    layout_segments: [],
    style: {
      font_family: "Montserrat ExtraBold",
      hook: { enabled: false },
      subtitle: {
        enabled: true,
        mode: "highlight_word",
        size: 104,
        uppercase: false,
        language_mode: languageMode,
        animation: { mode: animation, type: "pop" },
      },
    },
  };
}

/** Project spoken in Japanese and translated into Indonesian. */
function makeCtx(language: string): DocContext {
  return {
    duration: 10,
    language,
    captionLanguages: { source: "ja", target: "id" },
    boundaries: [],
    hasFacecam: false,
    autoLayout: null,
  };
}

const PLAYBACK: UseClipPlaybackResult = {
  sourceSize: null,
  videoRef: { current: null },
  blurCanvasRef: { current: null },
  segments: [],
  activeSegment: null,
  segmentIndex: 0,
  outTime: 0.7,
  duration: 10,
  playing: false,
  isEnded: false,
  looping: false,
  setLooping: () => {},
  mediaError: null,
  prefs: { volume: 1, muted: false, rate: 1 },
  updatePrefs: () => {},
  play: async () => {},
  pause: () => {},
  toggle: async () => {},
  seek: () => {},
  seekBy: () => {},
  stepFrame: () => {},
  replay: () => {},
  videoProps: {
    src: "",
    onLoadedMetadata: () => {},
    onTimeUpdate: () => {},
    onError: () => {},
  },
};

beforeEach(() => {
  vi.stubGlobal("fetch", vi.fn(() => Promise.resolve(new Response("[]"))));
});

describe("stage preview splits a line by its own language", () => {
  const cases = [
    { name: "translated line, target mode", line: TRANSLATED, mode: "target", ctxLanguage: "id", text: "Rahasia sukses" },
    { name: "translated line without original text, original mode", line: TRANSLATED, mode: "original", ctxLanguage: "ja", text: "Rahasia sukses" },
    { name: "untranslated line, target mode", line: UNTRANSLATED, mode: "target", ctxLanguage: "id", text: "成功の秘密" },
    { name: "untranslated line, bilingual mode", line: UNTRANSLATED, mode: "bilingual", ctxLanguage: "id", text: "成功の秘密" },
  ] as const;

  for (const animation of ["none", "word"] as const) {
    for (const c of cases) {
      it(`${c.name}, animation ${animation}`, () => {
        const { container } = renderWithClient(
          <EditorStage
            doc={makeDoc(c.line, c.mode, animation)}
            ctx={makeCtx(c.ctxLanguage)}
            playback={PLAYBACK}
            selection={null}
            onSelect={() => {}}
            safeArea={false}
            onToggleSafeArea={() => {}}
          />,
        );
        expect(container.querySelector('[data-stage-key^="subtitle"]')?.textContent).toBe(c.text);
      });
    }
  }
});

it("style picker samples split the sample line by its own language", () => {
  renderWithClient(
    <EditorLibrary keywords={keywordControls()}
      category="gaya"
      projectId="proj-1"
      source={null}
      clipId="clip-1"
      doc={makeDoc(TRANSLATED, "original", "none")}
      ctx={makeCtx("ja")}
      locked={false}
      playerTime={0}
      playerPlaying={false}
      selection={{ kind: "line", id: 1 }}
      projectStyle={{}}
      onCategory={() => {}}
      onSelect={() => {}}
      seek={() => {}}
      dispatch={() => {}}
      preview={() => {}}
      commit={() => {}}
    />,
  );
  openPicker("Mode subtitel: Sorot kata");
  expect(screen.getByRole("radio", { name: "Per baris" })).toHaveTextContent("Rahasia sukses");
});
