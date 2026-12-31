import { cleanup, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CaptionAnimation, SubtitleLine } from "../api/clips";
import {
  ACTIVE_TYPE_OPTIONS,
  CAPTION_MODE_OPTIONS,
  LINE_ANIMATION_OPTIONS,
  WORD_TYPE_OPTIONS,
} from "../editor/animationOptions";
import {
  LineAnimationPickers,
  SubtitleAnimationPickers,
} from "../editor/picker/CaptionAnimationPickers";
import { openPicker, pickAnimation, renderWithClient, tileNames } from "./animationPickerHelpers";

const LINE: SubtitleLine = {
  id: 7,
  start: 3,
  end: 5,
  text: "halo semua apa kabar",
  text_original: "hello everyone how are you",
};

function docStyle(animation: CaptionAnimation, extra: Record<string, unknown> = {}) {
  return { subtitle: { mode: "line", size: 104, animation, ...extra } };
}

beforeEach(() => {
  vi.stubGlobal("fetch", vi.fn(() => Promise.resolve(new Response("[]"))));
});

describe("SubtitleAnimationPickers", () => {
  function setup(style: Record<string, unknown>, line: SubtitleLine | null = LINE, locked = false, language = "id") {
    const dispatch = vi.fn();
    renderWithClient(
      <SubtitleAnimationPickers onApplyStyle={dispatch}
        docStyle={style}
        sampleLine={line}
        language={language}
        locked={locked}
        dispatch={dispatch}
      />,
    );
    return dispatch;
  }

  it("Mode subtitel dispatches setStyle subtitle.mode", () => {
    const dispatch = setup(docStyle({ mode: "none", type: "pop" }));
    pickAnimation("Mode subtitel: Per baris", "Sorot kata");
    expect(dispatch).toHaveBeenCalledExactlyOnceWith({
      type: "setStyle",
      path: ["subtitle", "mode"],
      value: "highlight_word",
    });
  });

  it("offers Kata kunci, and no spoken word animation in that mode", () => {
    const dispatch = setup(docStyle({ mode: "none", type: "pop" }));
    pickAnimation("Mode subtitel: Per baris", "Kata kunci");
    expect(dispatch).toHaveBeenCalledExactlyOnceWith({
      type: "setStyle", path: ["subtitle", "mode"], value: "keyword",
    });
    cleanup();
    setup(docStyle({ mode: "active", type: "wiggle" }, { mode: "keyword" }));
    openPicker("Animasi subtitel: Tanpa animasi");
    expect(tileNames()).toEqual(["Tanpa animasi", "Per kata"]);
  });

  it("Animasi subtitel keeps a valid type and coerces an invalid one", () => {
    const dispatch = setup(docStyle({ mode: "word", type: "fade" }));
    openPicker("Animasi subtitel: Per kata");
    expect(tileNames()).toEqual(CAPTION_MODE_OPTIONS.map((o) => o.label));
    screen.getByRole("radio", { name: "Kata aktif" }).click();
    expect(dispatch).toHaveBeenLastCalledWith({
      type: "setStyle",
      path: ["subtitle", "animation"],
      value: { mode: "active", type: "pop" },
    });
  });

  it("Jenis animasi subtitel lists the active mode's types and dispatches the pick", () => {
    const dispatch = setup(docStyle({ mode: "active", type: "zoom" }));
    const dialog = openPicker("Jenis animasi subtitel: Zoom");
    expect(tileNames()).toEqual(ACTIVE_TYPE_OPTIONS.map((o) => o.label));
    expect(dialog).toHaveAccessibleDescription(
      "Kata aktif: kata yang diucapkan diberi gerak.",
    );
    screen.getByRole("radio", { name: "Sapu" }).click();
    expect(dispatch).toHaveBeenLastCalledWith({
      type: "setStyle",
      path: ["subtitle", "animation"],
      value: { mode: "active", type: "sweep" },
    });
  });

  it("hides Jenis animasi subtitel when the clip has no animation", () => {
    setup({});
    expect(screen.getByRole("button", { name: "Animasi subtitel: Tanpa animasi" })).toBeEnabled();
    expect(screen.queryByRole("button", { name: /^Jenis animasi/ })).toBeNull();
  });

  it("samples show the first three words, the original text in original mode, or a fallback", () => {
    const style = docStyle({ mode: "none", type: "pop" }, { language_mode: "original" });
    setup(style);
    openPicker("Mode subtitel: Per baris");
    const tile = screen.getByRole("radio", { name: "Per baris" });
    expect(within(tile).getByText("hello everyone how")).toBeInTheDocument();
  });

  it("falls back to sample text without a subtitle line", () => {
    setup(docStyle({ mode: "none", type: "pop" }), null);
    openPicker("Mode subtitel: Per baris");
    const tile = screen.getByRole("radio", { name: "Per baris" });
    expect(within(tile).getByText("Contoh teks subtitel")).toBeInTheDocument();
  });

  it("keeps the Indonesian fallback as three words for a language without spaces", () => {
    setup(docStyle({ mode: "word", type: "pop" }), null, false, "ja");
    openPicker("Jenis animasi subtitel: Pop");
    const tile = screen.getByRole("radio", { name: "Pop" });
    for (const word of ["Contoh", "teks", "subtitel"]) {
      expect(within(tile).getByText(word)).toBeInTheDocument();
    }
  });

  it("disables every trigger when locked", () => {
    setup(docStyle({ mode: "word", type: "pop" }), LINE, true);
    const triggers = screen.getAllByRole("button");
    expect(triggers).toHaveLength(3);
    for (const trigger of triggers) expect(trigger).toBeDisabled();
  });
});

describe("LineAnimationPickers", () => {
  function setup(animation: CaptionAnimation | null) {
    const dispatch = vi.fn();
    renderWithClient(
      <LineAnimationPickers
        line={{ ...LINE, animation }}
        docStyle={docStyle({ mode: "word", type: "fade" })}
        language="id"
        locked={false}
        dispatch={dispatch}
      />,
    );
    return dispatch;
  }

  it("Ikuti klip dispatches null", () => {
    const dispatch = setup({ mode: "active", type: "zoom" });
    expect(openPicker("Animasi baris: Kata aktif")).toHaveAccessibleDescription(
      "Ikuti klip memakai animasi subtitel di tab Gaya.",
    );
    expect(tileNames()).toEqual(LINE_ANIMATION_OPTIONS.map((o) => o.label));
    screen.getByRole("radio", { name: "Ikuti klip" }).click();
    expect(dispatch).toHaveBeenCalledExactlyOnceWith({
      type: "setLineAnimation",
      id: 7,
      animation: null,
    });
  });

  it("changing the mode keeps the line type when it is valid", () => {
    const dispatch = setup({ mode: "active", type: "zoom" });
    pickAnimation("Animasi baris: Kata aktif", "Per kata");
    expect(dispatch).toHaveBeenLastCalledWith({
      type: "setLineAnimation",
      id: 7,
      animation: { mode: "word", type: "zoom" },
    });
  });

  it("Jenis animasi baris lists word types and dispatches the pick", () => {
    const dispatch = setup({ mode: "word", type: "pop" });
    openPicker("Jenis animasi baris: Pop");
    expect(tileNames()).toEqual(WORD_TYPE_OPTIONS.map((o) => o.label));
    screen.getByRole("radio", { name: "Ngetik" }).click();
    expect(dispatch).toHaveBeenLastCalledWith({
      type: "setLineAnimation",
      id: 7,
      animation: { mode: "word", type: "typewriter" },
    });
  });

  it.each([null, { mode: "none", type: "pop" } as const])(
    "hides Jenis animasi baris for %o",
    (animation) => {
      setup(animation);
      expect(screen.getAllByRole("button")).toHaveLength(1);
    },
  );
});
