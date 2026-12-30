import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import defaultStyle from "../../../shared/style_default.json";
import type { SourceInfo } from "../api/projectSource";
import type { EditAction, EditDoc } from "../editor/doc";
import { SourceLibrary } from "../editor/library/SourceLibrary";
import { NO_SOURCE, YOUTUBE_SOURCE } from "./clipFixtures";
import { capsule } from "./noticeHarness";
import { json, makeSourceDoc, renderWithApp } from "./sourceLabelHelpers";

const { font_family, color, opacity, box, shadow } = defaultStyle.source_label;
const BASE_LOOK = { font_family, color, opacity, box, shadow };
const PRESETS = ["Kotak Hitam", "Pil Putih", "Pil Hitam", "Kotak Merah", "Kotak Kuning", "Garis Tepi", "Polos", "Elegan"].map(
  (name, i) => ({
    id: `p${i}`,
    name,
    description: `Gaya ${name}`,
    look: i === 0 ? BASE_LOOK : { ...BASE_LOOK, color: `#00000${i}` },
  }),
);
const MANUAL: SourceInfo = {
  ...YOUTUBE_SOURCE,
  name: "Budi Baru",
  origin: "manual",
  overridden: true,
  label_text: "YT: Budi Baru",
  credit_text: "Sumber: YouTube - Budi Baru",
};
const NAME_USED = { name: "Sari", platform: "tiktok", label_text: "TikTok: Sari" };

let patches: unknown[];
let patchReply: () => Response | Promise<Response>;
let presetReply: () => Response | Promise<Response>;
let usedNames: unknown[];

interface PanelOptions {
  source?: SourceInfo | null;
  doc?: EditDoc;
  projectId?: string | null;
  durationS?: number;
  locked?: boolean;
  dispatch?: (a: EditAction) => void;
}

function panel({
  source = YOUTUBE_SOURCE,
  doc = makeSourceDoc(),
  projectId = "proj-1",
  durationS = 40,
  locked = false,
  dispatch = vi.fn(),
}: PanelOptions = {}) {
  return (
    <SourceLibrary
      projectId={projectId}
      source={source}
      doc={doc}
      projectStyle={{}}
      durationS={durationS}
      locked={locked}
      dispatch={dispatch}
    />
  );
}

const nameField = () => screen.getByRole("textbox", { name: "Nama sumber" });
const type = (value: string) => fireEvent.change(nameField(), { target: { value } });

describe("SourceLibrary", () => {
  beforeEach(() => {
    patches = [];
    usedNames = [];
    patchReply = () => json({ id: "proj-1", source: MANUAL });
    presetReply = () => json({ presets: PRESETS });
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input);
      if (init?.method === "PATCH" && url === "/api/projects/proj-1") {
        patches.push(JSON.parse(String(init.body)));
        return patchReply();
      }
      if (url.includes("/source-names")) return json({ names: usedNames });
      if (url.includes("/source-label-presets")) return presetReply();
      return json({ fonts: [] });
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each([
    [YOUTUBE_SOURCE, "Budi", "Otomatis dari YouTube"],
    [{ ...YOUTUBE_SOURCE, origin: "file" as const }, "Budi", "Dibaca dari file"],
    [{ ...MANUAL, auto_name: null }, "Budi Baru", "Diisi sendiri"],
    [MANUAL, "Budi Baru", "Diisi sendiri. Otomatis: Budi"],
    [NO_SOURCE, "", "Nama sumber belum ada. Isi nama supaya label dan kredit tampil."],
  ])("keeps the name editable and says where it came from (%#)", (source, name, note) => {
    renderWithApp(panel({ source }));
    expect(nameField()).toHaveValue(name);
    expect(nameField()).toBeEnabled();
    expect(nameField()).toHaveAttribute("maxLength", "60");
    expect(screen.getByText(note)).toBeInTheDocument();
  });

  it("saves once on Enter then blur, and never without a change", async () => {
    renderWithApp(panel());
    fireEvent.blur(nameField());
    type("  Budi  ");
    fireEvent.blur(nameField());
    expect(patches).toEqual([]);

    type("Budi  Baru ");
    fireEvent.keyDown(nameField(), { key: "Enter" });
    fireEvent.blur(nameField());
    await waitFor(() => expect(capsule()).toHaveTextContent("Sumber disimpan."));
    expect(patches).toEqual([{ source_name: "Budi Baru" }]);
  });

  it("Escape restores the stored name and an emptied name is sent as null", async () => {
    renderWithApp(panel());
    type("Salah");
    fireEvent.keyDown(nameField(), { key: "Escape" });
    expect(nameField()).toHaveValue("Budi");
    fireEvent.blur(nameField());
    expect(patches).toEqual([]);

    type("");
    fireEvent.blur(nameField());
    await waitFor(() => expect(patches).toEqual([{ source_name: null }]));
  });

  it("saves the draft when the panel closes, exactly once", async () => {
    const first = renderWithApp(panel());
    type("Tanpa blur");
    first.unmount();
    await waitFor(() => expect(patches).toEqual([{ source_name: "Tanpa blur" }]));

    patches = [];
    const second = renderWithApp(panel());
    type("Dengan blur");
    fireEvent.blur(nameField());
    second.unmount();
    await waitFor(() => expect(patches).toHaveLength(1));
    await Promise.resolve();
    expect(patches).toEqual([{ source_name: "Dengan blur" }]);
  });

  it("a refetch does not replace the draft; after saving the server's name shows", async () => {
    const { rerender } = renderWithApp(panel());
    type("Sedang diketik");
    rerender(panel({ source: { ...YOUTUBE_SOURCE, name: "Dari server" } }));
    expect(nameField()).toHaveValue("Sedang diketik");

    fireEvent.blur(nameField());
    await waitFor(() => expect(capsule()).toBeInTheDocument());
    rerender(panel({ source: MANUAL }));
    await waitFor(() => expect(nameField()).toHaveValue("Budi Baru"));
  });

  it("text typed while a save is running stays in the field", async () => {
    let answer: (r: Response) => void = () => {};
    patchReply = () => new Promise((resolve) => (answer = resolve));
    renderWithApp(panel());
    type("Satu");
    fireEvent.keyDown(nameField(), { key: "Enter" });
    await waitFor(() => expect(patches).toHaveLength(1));
    type("Satu dua");
    answer(json({ id: "proj-1", source: MANUAL }));
    await waitFor(() => expect(capsule()).toBeInTheDocument());
    expect(nameField()).toHaveValue("Satu dua");
  });

  it.each([
    ["typing", async () => {
      type("Budi Baru");
      fireEvent.keyDown(nameField(), { key: "Enter" });
    }],
    ["picking a used name", async () => {
      fireEvent.change(await screen.findByRole("combobox", { name: "Pernah dipakai" }), { target: { value: "0" } });
    }],
  ])("sends the old name again when it is typed back while %s is still being saved", async (_how, change) => {
    usedNames = [NAME_USED];
    const stored: SourceInfo = { ...MANUAL, name: "Budi", auto_name: null };
    let finishFirst: (r: Response) => void = () => {};
    patchReply = () => new Promise<Response>((resolve) => (finishFirst = resolve));
    renderWithApp(panel({ source: stored }));
    await change();
    await waitFor(() => expect(patches).toHaveLength(1));

    type("Bud");
    type("Budi");
    fireEvent.blur(nameField());
    patchReply = () => json({ id: "proj-1", source: stored });
    finishFirst(json({ id: "proj-1", source: MANUAL }));
    await waitFor(() => expect(patches).toHaveLength(2));
    expect(patches[1]).toEqual({ source_name: "Budi" });
  });

  it("shows the server's message and keeps the draft when saving fails, then can retry", async () => {
    patchReply = () => json({ error: { code: "INVALID_INPUT", message: "Nama terlalu panjang." } }, 422);
    renderWithApp(panel());
    type("Gagal");
    fireEvent.blur(nameField());
    expect(await screen.findByRole("alert")).toHaveTextContent("Nama terlalu panjang.");
    expect(nameField()).toHaveValue("Gagal");

    patchReply = () => json({ id: "proj-1", source: MANUAL });
    fireEvent.blur(nameField());
    await waitFor(() => expect(patches).toHaveLength(2));
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  });

  it("offers the automatic name back only when it was overridden", async () => {
    const { rerender } = renderWithApp(panel());
    const back = () => screen.queryByRole("button", { name: "Kembalikan ke otomatis" });
    expect(back()).toBeNull();
    rerender(panel({ source: { ...MANUAL, auto_name: null } }));
    expect(back()).toBeNull();
    rerender(panel({ source: { ...YOUTUBE_SOURCE, platform: "tiktok", overridden: true } }));
    expect(screen.getByText("Platform diubah sendiri.")).toBeInTheDocument();
    rerender(panel({ source: MANUAL }));
    expect(screen.queryByText("Platform diubah sendiri.")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Kembalikan ke otomatis" }));
    await waitFor(() => expect(patches).toEqual([{ source_name: null, source_platform: null }]));
  });

  it("uses the suggested name, another platform and a name used before", async () => {
    usedNames = [NAME_USED];
    renderWithApp(panel({ source: { ...NO_SOURCE, suggestion: "Rina" } }));
    fireEvent.click(screen.getByRole("button", { name: "Pakai" }));
    await waitFor(() => expect(patches).toEqual([{ source_name: "Rina" }]));

    fireEvent.change(screen.getByRole("combobox", { name: "Platform" }), { target: { value: "instagram" } });
    await waitFor(() => expect(patches[1]).toEqual({ source_platform: "instagram" }));

    const used = await screen.findByRole("combobox", { name: "Pernah dipakai" });
    fireEvent.change(used, {
      target: { value: within(used).getByRole<HTMLOptionElement>("option", { name: "TikTok: Sari" }).value },
    });
    await waitFor(() => expect(patches[2]).toEqual({ source_name: "Sari", source_platform: "tiktok" }));
  });

  it("does not list used names while there is an automatic name", async () => {
    usedNames = [NAME_USED];
    renderWithApp(panel());
    await screen.findByRole("group", { name: "Preset label" });
    expect(screen.queryByRole("combobox", { name: "Pernah dipakai" })).toBeNull();
  });

  it("does not offer the name this project already uses", async () => {
    usedNames = [{ platform: "youtube", name: "Budi Baru", label_text: "YT: Budi Baru" }];
    const source = { ...MANUAL, auto_name: null };
    const view = renderWithApp(panel({ source }));
    await screen.findByRole("group", { name: "Preset label" });
    expect(screen.queryByRole("combobox", { name: "Pernah dipakai" })).toBeNull();
    view.unmount();

    usedNames = [...usedNames, NAME_USED];
    renderWithApp(panel({ source }));
    const used = await screen.findByRole("combobox", { name: "Pernah dipakai" });
    expect(within(used).getAllByRole("option").map((o) => o.textContent)).toEqual(["Pilih nama", "TikTok: Sari"]);
  });

  it("switches label, credit and timing via preview modal, and hides what only the label uses", () => {
    const dispatch = vi.fn();
    const { rerender } = renderWithApp(panel({ dispatch }));
    expect(screen.getByText("Sumber: YouTube - Budi")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("checkbox", { name: "Tampilkan di video" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Tulis di caption" }));

    const trigger = screen.getByRole("button", { name: "Kapan tampil: Sepanjang klip" });
    expect(trigger).toHaveAttribute("aria-haspopup", "dialog");
    expect(trigger).toHaveTextContent("Ganti");
    fireEvent.click(trigger);

    const dialog = screen.getByRole("dialog", { name: "Kapan label sumber tampil" });
    expect(
      within(dialog).getByText(
        "Pilih jendela tampil bawaan. Geser blok di lajur waktu untuk mengatur rentang sendiri.",
      ),
    ).toBeInTheDocument();
    const group = within(dialog).getByRole("radiogroup", { name: "Kapan label sumber tampil" });
    const tiles = within(group).getAllByRole("radio");
    expect(tiles).toHaveLength(4);
    expect(tiles[0]).toHaveTextContent("Di awal klip");
    expect(tiles[0]).toHaveTextContent("3 detik pertama");
    expect(tiles[1]).toHaveTextContent("Sepanjang klip");
    expect(tiles[1]).toHaveTextContent("Dari awal sampai akhir");
    expect(tiles[2]).toHaveTextContent("Di akhir klip");
    expect(tiles[2]).toHaveTextContent("3 detik terakhir");
    expect(tiles[0]).toHaveAttribute("aria-checked", "false");
    expect(tiles[1]).toHaveAttribute("aria-checked", "true");
    expect(tiles[2]).toHaveAttribute("aria-checked", "false");
    expect(tiles[0].querySelector(".source-timing-pill")).toHaveTextContent("YT: Budi");

    fireEvent.click(tiles[0]);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(dispatch.mock.calls.map(([a]) => a)).toEqual([
      { type: "setSourceOption", key: "source_label_on", on: false },
      { type: "setSourceOption", key: "source_credit_on", on: false },
      { type: "setSourceLabel", patch: { timing: "start", start: null, end: null } },
    ]);

    rerender(panel({ source: NO_SOURCE, doc: makeSourceDoc({}, { source_label_on: false }) }));
    expect(screen.queryByRole("button", { name: /^Kapan tampil:/ })).toBeNull();
    expect(screen.queryByText("Preset label")).toBeNull();
    expect(screen.queryByText(/^Sumber: /)).toBeNull();
  });

  it("shows custom range and banner, keeps all tiles unchecked, and resets to built-in window", () => {
    const dispatch = vi.fn();
    renderWithApp(
      panel({
        source: NO_SOURCE,
        doc: makeSourceDoc({ timing: "custom", start: 12, end: 25 }),
        durationS: 40,
        dispatch,
      }),
    );

    const trigger = screen.getByRole("button", { name: "Kapan tampil: Kustom (00:12 – 00:25)" });
    expect(screen.queryByText("Di luar durasi klip — label disembunyikan.")).toBeNull();
    fireEvent.click(trigger);

    const dialog = screen.getByRole("dialog", { name: "Kapan label sumber tampil" });
    expect(
      within(dialog).getByText(
        "Saat ini memakai rentang Kustom (00:12 – 00:25). Klik salah satu pilihan di bawah untuk mengembalikan ke jendela bawaan.",
      ),
    ).toBeInTheDocument();
    const tiles = within(dialog).getAllByRole("radio");
    for (const tile of tiles) expect(tile).toHaveAttribute("aria-checked", "false");
    expect(tiles[0].querySelector(".source-timing-pill")).toHaveTextContent("Nama sumber");

    fireEvent.click(tiles[2]);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(dispatch).toHaveBeenCalledWith({
      type: "setSourceLabel",
      patch: { timing: "end", start: null, end: null },
    });
  });

  it.each([
    [2.6, 3.4, "00:02,60 – 00:03,40"],
    [59.6, 60.4, "00:59,60 – 01:00,40"],
    [0.1, 3.1, "00:00 – 00:03"],
  ])("tells the two ends of a custom range apart (%s to %s)", (start, end, range) => {
    renderWithApp(panel({ doc: makeSourceDoc({ timing: "custom", start, end }), durationS: 90 }));
    expect(screen.getByRole("button", { name: `Kapan tampil: Kustom (${range})` })).toBeInTheDocument();
  });

  it("shows raw saved custom range and hidden note when clip is shorter than saved start", () => {
    renderWithApp(
      panel({
        doc: makeSourceDoc({ timing: "custom", start: 10, end: 14 }),
        durationS: 8,
      }),
    );

    const trigger = screen.getByRole("button", { name: "Kapan tampil: Kustom (00:10 – 00:14)" });
    expect(trigger).toHaveAccessibleDescription("Di luar durasi klip — label disembunyikan.");
    expect(screen.getByText("Di luar durasi klip — label disembunyikan.")).toBeInTheDocument();

    fireEvent.click(trigger);
    const dialog = screen.getByRole("dialog", { name: "Kapan label sumber tampil" });
    expect(
      within(dialog).getByText(
        "Saat ini memakai rentang Kustom (00:10 – 00:14). Klik salah satu pilihan di bawah untuk mengembalikan ke jendela bawaan. Di luar durasi klip — label disembunyikan.",
      ),
    ).toBeInTheDocument();
  });

  it("supports arrow keys, Escape focus restoration, and reduced-motion mode in timing modal", () => {
    const origMatchMedia = window.matchMedia;
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      writable: true,
      value: vi.fn().mockImplementation((query: string) => ({
        matches: query === "(prefers-reduced-motion: reduce)",
        media: query,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      })),
    });

    try {
      const dispatch = vi.fn();
      renderWithApp(panel({ dispatch }));
      const trigger = screen.getByRole("button", { name: "Kapan tampil: Sepanjang klip" });
      trigger.focus();
      fireEvent.click(trigger);

      const group = screen.getByRole("radiogroup", { name: "Kapan label sumber tampil" });
      expect(group).toHaveClass("is-reduced-motion");
      const tiles = within(group).getAllByRole("radio");
      expect(tiles[1]).toHaveFocus();

      fireEvent.keyDown(group, { key: "ArrowRight" });
      expect(tiles[2]).toHaveFocus();
      fireEvent.keyDown(group, { key: "ArrowLeft" });
      expect(tiles[1]).toHaveFocus();
      fireEvent.keyDown(group, { key: "ArrowLeft" });
      expect(tiles[0]).toHaveFocus();
      fireEvent.keyDown(group, { key: "End" });
      expect(tiles[3]).toHaveFocus();
      fireEvent.keyDown(group, { key: "Home" });
      expect(tiles[0]).toHaveFocus();

      const dialog = screen.getByRole("dialog");
      fireEvent(dialog, new Event("cancel", { cancelable: true }));
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(trigger).toHaveFocus();

      fireEvent.click(trigger);
      fireEvent.click(screen.getByRole("radio", { name: /Sepanjang klip/ }));
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(dispatch).not.toHaveBeenCalled();
    } finally {
      Object.defineProperty(window, "matchMedia", {
        configurable: true,
        writable: true,
        value: origMatchMedia,
      });
    }
  });

  it("shows eight presets in their own look and marks the one in use", async () => {
    const dispatch = vi.fn();
    const { rerender } = renderWithApp(panel({ dispatch }));
    expect(screen.getByText("Memuat preset...")).toBeInTheDocument();
    const gallery = await screen.findByRole("group", { name: "Preset label" });
    const tiles = within(gallery).getAllByRole("button");
    expect(tiles.map((t) => t.getAttribute("aria-label"))).toEqual(PRESETS.map((p) => `Terapkan preset label ${p.name}`));
    expect(tiles[0]).toHaveAttribute("aria-pressed", "true");
    expect(tiles[1]).toHaveAttribute("aria-pressed", "false");
    expect(tiles[0]).toHaveTextContent("YT: Budi");
    fireEvent.click(tiles[1]);
    expect(dispatch).toHaveBeenCalledWith({ type: "setSourceLabel", patch: PRESETS[1].look });

    rerender(panel({ source: NO_SOURCE, doc: makeSourceDoc({ color: "#000001", size: 60 }) }));
    expect(tiles[1]).toHaveAttribute("aria-pressed", "true");
    expect(tiles[0]).toHaveTextContent("Nama sumber");
  });

  it("says when the presets cannot be loaded", async () => {
    presetReply = () => json({}, 500);
    renderWithApp(panel());
    expect(await screen.findByRole("alert")).toHaveTextContent("Preset label gagal dimuat.");
  });

  it("explains a compilation and disables everything while locked, closing an open timing modal", async () => {
    const { rerender } = renderWithApp(panel({ projectId: null }));
    expect(screen.getByText("Klip gabungan berisi beberapa video, jadi label sumber belum tersedia.")).toBeInTheDocument();
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.queryByRole("checkbox")).toBeNull();

    rerender(panel({ source: { ...MANUAL, suggestion: "Rina" }, locked: false }));
    fireEvent.click(screen.getByRole("button", { name: "Kapan tampil: Sepanjang klip" }));
    expect(screen.getByRole("dialog", { name: "Kapan label sumber tampil" })).toBeInTheDocument();

    rerender(panel({ source: { ...MANUAL, suggestion: "Rina" }, locked: true }));
    expect(screen.queryByRole("dialog")).toBeNull();
    await screen.findByRole("group", { name: "Preset label" });
    for (const role of ["textbox", "combobox", "checkbox", "button"]) {
      for (const el of screen.getAllByRole(role)) expect(el).toBeDisabled();
    }

    rerender(panel({ source: { ...MANUAL, suggestion: "Rina" }, locked: false }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
