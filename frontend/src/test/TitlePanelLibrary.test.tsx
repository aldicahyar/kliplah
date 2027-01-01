import { fireEvent, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { DEFAULT_AUDIO } from "../editor/audio/clipAudio";
import type { EditDoc } from "../editor/doc";
import { withPanelLook } from "../editor/panelStyle";
import { TITLE_PANEL_LOOK_LIST } from "../lib/titlePanel";
import { TitlePanelLibrary } from "../editor/library/TitlePanelLibrary";
import * as previewFonts from "../lib/usePreviewFonts";
import { renderWithQuery as render } from "./renderWithQuery";

function makeDoc(overrides: Partial<EditDoc> = {}): EditDoc {
  return {
    aspect: "9:16",
    hook_text: "Kenapa dokter susah komunikasi?",
    hook_marks: [],
    pieces: [],
    subtitles: [],
    layout_segments: [],
    overlays: [],
    effects: [],
    audio: DEFAULT_AUDIO,
    source_label_on: false,
    source_credit_on: false,
    cover: null,
    bumpers: null,
    style: { font_family: "Montserrat ExtraBold", hook: { enabled: true } },
    ...overrides,
  };
}

describe("editor/library/TitlePanelLibrary", () => {
  it("loads the font of every look so the tiles show their real letters", () => {
    const spy = vi.spyOn(previewFonts, "usePreviewFonts").mockImplementation(() => {});
    render(<TitlePanelLibrary doc={makeDoc()} language="id" locked={false} dispatch={vi.fn()} />);
    expect(spy).toHaveBeenCalledWith(TITLE_PANEL_LOOK_LIST.map((look) => look.panel.font_family));
    spy.mockRestore();
  });

  it("lists Tanpa panel and all 10 looks with aria-pressed and note, using clip title or fallback", () => {
    const dispatch = vi.fn();
    const { rerender } = render(
      <TitlePanelLibrary doc={makeDoc()} language="id" locked={false} dispatch={dispatch} />,
    );
    expect(screen.getByText("Panel judul")).toBeInTheDocument();
    expect(screen.getByText("Judul tampil di atas gambar sepanjang klip.")).toBeInTheDocument();
    const noneBtn = screen.getByRole("button", { name: "Tanpa panel" });
    expect(noneBtn).toHaveAttribute("aria-pressed", "true");
    expect(screen.getAllByTestId("title-panel-layer")).toHaveLength(TITLE_PANEL_LOOK_LIST.length);
    expect(screen.getAllByText(/Kenapa dokter/).length).toBeGreaterThan(0);

    const komikBtn = screen.getByRole("button", { name: /Kuning Komik/ });
    expect(komikBtn).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(komikBtn);
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(dispatch).toHaveBeenCalledWith({
      type: "replaceStyle",
      style: withPanelLook(makeDoc().style, "kuning-komik"),
    });

    const activeDoc = makeDoc({ hook_text: "", style: withPanelLook(makeDoc().style, "kuning-komik") });
    rerender(<TitlePanelLibrary doc={activeDoc} language="id" locked={true} dispatch={dispatch} />);
    expect(screen.getByRole("button", { name: /Kuning Komik/ })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: /Kuning Komik/ })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Tanpa panel" })).toBeDisabled();
    expect(screen.getAllByText("Judul klip").length).toBe(TITLE_PANEL_LOOK_LIST.length);
  });
});
