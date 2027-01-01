import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { expect, it, vi } from "vitest";
import { DEFAULT_AUDIO } from "../editor/audio/clipAudio";
import { reduceDoc, type DocContext, type EditAction, type EditDoc } from "../editor/doc";
import { HookProps, type HookPropsView } from "../editor/properties/HookProps";
import { keywordControls } from "./keywordControls";

const DOC: EditDoc = {
  hook_text: "Harga beras naik",
  hook_marks: [{ i: 1, by: "user" }],
  aspect: "9:16",
  pieces: [],
  effects: [],
  layout_segments: [],
  subtitles: [],
  overlays: [],
  audio: DEFAULT_AUDIO,
  source_label_on: false,
  source_credit_on: false,
  cover: null,
  bumpers: null,
  style: { hook: { color: "#FFFFFF" } },
};

function setup(patch: Partial<HookPropsView> = {}) {
  const dispatch = vi.fn();
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <HookProps keywords={keywordControls(dispatch)}
        doc={DOC} hookOptions={[]} language="id" titleLanguage="id" locked={false}
        dispatch={dispatch} preview={vi.fn()} commit={vi.fn()} {...patch}
      />
    </QueryClientProvider>,
  );
  return dispatch;
}
const withColor = (mark_color: string | null) => ({ ...DOC, style: { hook: { mark_color } } });

it("turning the second color on fills a color and marks no word", () => {
  const dispatch = setup();
  expect(screen.queryByRole("group", { name: "Kata judul berwarna kedua" })).toBeNull();
  fireEvent.click(screen.getByRole("checkbox", { name: "Warna kedua" }));
  expect(dispatch.mock.calls).toEqual([
    [{ type: "setStyle", path: ["hook", "mark_color"], value: "#E53935" }],
  ]);
});

it("turning it off clears the color", () => {
  const dispatch = setup({ doc: withColor("#FF7A1A") });
  fireEvent.click(screen.getByRole("checkbox", { name: "Warna kedua" }));
  expect(dispatch).toHaveBeenCalledWith({ type: "setStyle", path: ["hook", "mark_color"], value: null });
});

it("the words of the title are buttons that mark them", () => {
  const dispatch = setup({ doc: withColor("#FF7A1A") });
  expect(screen.getByText("Klik kata yang ingin diberi warna kedua.")).toBeInTheDocument();
  const words = within(screen.getByRole("group", { name: "Kata judul berwarna kedua" })).getAllByRole("button");
  expect(words.map((word) => [word.textContent, word.getAttribute("aria-pressed")])).toEqual([
    ["Harga", "false"], ["beras", "true"], ["naik", "false"],
  ]);
  fireEvent.click(words[2]);
  expect(dispatch).toHaveBeenCalledWith({ type: "toggleHookWord", index: 2, word: "naik" });
});

it("offers to mark the title by itself while no word of it is marked", () => {
  const keywords = keywordControls();
  setup({ doc: { ...withColor("#FF7A1A"), hook_marks: [] }, keywords });
  fireEvent.click(screen.getByRole("button", { name: "Tandai otomatis" }));
  expect(keywords.suggestNow).toHaveBeenCalledExactlyOnceWith("hook");
  cleanup();
  setup({ doc: withColor("#FF7A1A") });
  expect(screen.queryByRole("button", { name: "Tandai otomatis" })).toBeNull();
});

it("is locked while the clip renders", () => {
  setup({ doc: withColor("#FF7A1A"), locked: true });
  expect(screen.getByRole("checkbox", { name: "Warna kedua" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "beras" })).toBeDisabled();
});

const CTX: DocContext = { duration: 10, language: null, boundaries: [], hasFacecam: false, autoLayout: null };

/** The title field on a document that really changes; returns the marks on screen. */
function openTitle() {
  let shown = DOC;
  let send: (action: EditAction) => void = () => {};
  function Editor() {
    const [doc, setDoc] = useState(DOC);
    shown = doc;
    send = (action) => setDoc((old) => reduceDoc(old, action, CTX));
    return (
      <HookProps
        doc={doc} hookOptions={[]} language="id" titleLanguage={null} locked={false}
        dispatch={send} preview={send} commit={vi.fn()} keywords={keywordControls(send)}
      />
    );
  }
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <Editor />
    </QueryClientProvider>,
  );
  const field = screen.getByRole("textbox", { name: "Teks hook" });
  return {
    type: (...texts: string[]) => texts.forEach((value) => fireEvent.change(field, { target: { value } })),
    blur: () => fireEvent.blur(field),
    send: (action: EditAction) => act(() => send(action)),
    marks: () => shown.hook_marks.map((mark) => mark.i),
  };
}

it("keeps the mark of a word that is erased and typed again", () => {
  const title = openTitle();
  title.type("Harga ber naik", "Harga  naik");
  expect(title.marks()).toEqual([]);
  title.type("Harga m naik", "Harga murah naik");
  expect(title.marks()).toEqual([1]);
});

it("offers Huruf judul with Sama dengan subtitel defaulting to null when panel is off", () => {
  const dispatch = setup({ doc: { ...DOC, style: { hook: { font_family: "Anton" } } } });
  const select = screen.getByLabelText("Huruf judul");
  expect(select).toHaveValue("Anton");
  expect(screen.getAllByRole("option")[0]).toHaveTextContent("Sama dengan subtitel");
  fireEvent.change(select, { target: { value: "" } });
  expect(dispatch).toHaveBeenCalledWith({
    type: "setStyle",
    path: ["hook", "font_family"],
    value: null,
  });
});

it("keeps the mark when a space is removed and put back", () => {
  const title = openTitle();
  title.type("Hargaberas naik", "Harga beras naik");
  expect(title.marks()).toEqual([1]);
});

it("starts from the marks on screen after they changed, or after leaving the field", () => {
  const title = openTitle();
  title.type("Harga beras naik lagi");
  title.send({ type: "toggleHookWord", index: 3, word: "lagi" });
  title.type("Harga beras naik lagi ya");
  expect(title.marks()).toEqual([1, 3]);
  title.type("naik lagi ya");
  title.blur();
  title.type("Harga beras naik lagi ya");
  expect(title.marks()).toEqual([3]);
});
