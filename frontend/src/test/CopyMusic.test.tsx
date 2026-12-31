import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ClipCrossItem, ClipWithStyleOut } from "../api/clips";
import * as versionDelete from "../components/clipGroup/VersionDeleteProvider";
import { NoticeProvider } from "../components/notice/NoticeProvider";
import { CopyMusic } from "../editor/audio/CopyMusic";
import { makeAudio, makeEffect, makeFullClip, makeListClip, makeSong, renderJob } from "./copyMusicHelpers";

const AUDIO = makeAudio({ music_volume: 12, sfx_volume: 60, music: makeSong(), sfx: [makeEffect("asal")] });

let list: ClipCrossItem[];
let clips: Map<string, ClipWithStyleOut>;
let projects: { id: string; status: string }[];
let refuse: Record<string, string>;
let listFails: boolean;
let patches: { id: string; audio: unknown }[];
/** When set, every PATCH waits for it. */
let gate: Promise<void> | null;
let listGate: Promise<void> | null;

function reply(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } });
}

async function answer(url: string, init?: RequestInit): Promise<Response> {
  if (url.startsWith("/api/projects")) return reply(projects);
  if (url.startsWith("/api/clips?")) {
    if (listGate) await listGate;
    if (listFails) return reply({ error: { code: "X", message: "Server sibuk." } }, 500);
    return reply({ items: list, total: list.length });
  }
  const id = url.split("/").pop() ?? "";
  if (init?.method !== "PATCH") return reply(clips.get(id));
  if (gate) await gate;
  if (refuse[id]) return reply({ error: { code: "X", message: refuse[id] } }, 409);
  const { audio } = JSON.parse(String(init.body));
  patches.push({ id, audio });
  clips.set(id, makeFullClip(id, { audio }));
  list = list.map((clip) => (clip.id === id ? { ...clip, audio } : clip));
  return reply(clips.get(id));
}

function setClips(next: ClipCrossItem[]) {
  list = next;
  clips = new Map(next.map((clip) => [clip.id, makeFullClip(clip.id, { audio: clip.audio, status: clip.status })]));
}

function Page() {
  const [open, setOpen] = useState(false);
  return (
    <div>
      <button type="button" onClick={() => setOpen(true)}>
        Pakai di klip lain
      </button>
      <CopyMusic
        open={open}
        onClose={() => setOpen(false)}
        clipId="a"
        projectId="p1"
        audio={AUDIO}
        songName="Santai sore"
      />
    </div>
  );
}

function App() {
  const [editing, setEditing] = useState(true);
  return (
    <>
      <button type="button" onClick={() => setEditing(false)}>
        Keluar editor
      </button>
      {editing ? <Page /> : null}
    </>
  );
}

async function openDialog() {
  const user = userEvent.setup();
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <NoticeProvider>
        <App />
      </NoticeProvider>
    </QueryClientProvider>,
  );
  await user.click(screen.getByRole("button", { name: "Pakai di klip lain" }));
  return user;
}

/** The visible capsule; the same words are also in a line for screen readers. */
const findNotice = (text: string) => screen.findByText(text, { selector: ".notice-message" });
const row = (name: RegExp) => screen.getByRole("checkbox", { name });
const confirm = (count: number) => screen.findByRole("button", { name: `Pakai di ${count} klip` });

beforeEach(() => {
  gate = null;
  listGate = null;
  refuse = {};
  patches = [];
  listFails = false;
  projects = [{ id: "p1", status: "ready" }, { id: "p2", status: "ready" }];
  setClips([
    makeListClip("a"),
    makeListClip("b"),
    makeListClip("c", { rank: 2, audio: makeAudio({ sfx: [makeEffect("milik-c")] }) }),
    makeListClip("d", { rank: 3, audio: makeAudio({ music: makeSong({ asset_id: "lain" }) }) }),
    makeListClip("e", { rank: 4, active_render_job: renderJob("queued") }),
    makeListClip("x", { project_id: "p2", project_title: "Wawancara" }),
  ]);
  vi.stubGlobal("fetch", vi.fn((url: string, init?: RequestInit) => answer(String(url), init)));
});

describe("CopyMusic", () => {
  it("shows loading, then this video open and ticked by default", async () => {
    let load = () => {};
    listGate = new Promise((resolve) => { load = resolve; });
    await openDialog();
    expect(screen.getByText("Memuat daftar klip...")).toBeInTheDocument();
    act(() => load());
    expect(await confirm(2)).toBeEnabled();
    expect(
      screen.getByText(/Lagu: Santai sore\. Musik 12%, suara asli 100%, efek suara 60%\./),
    ).toBeInTheDocument();
    expect(row(/Klip b/)).toBeChecked();
    expect(row(/Klip c/)).toBeChecked();
    expect(row(/Klip d · 9:16 · sudah ada musik/)).not.toBeChecked();
    expect(row(/Klip e · 9:16 · menunggu render/)).toBeDisabled();
    expect(screen.queryByRole("checkbox", { name: /Klip a/ })).toBeNull();
    const other = screen.getByText("Wawancara (1 klip)").closest("details");
    expect(other).not.toHaveAttribute("open");
  });

  it("blocks clips of an archived video", async () => {
    projects = [{ id: "p1", status: "archived" }];
    await openDialog();
    expect(await screen.findByRole("checkbox", { name: /Klip b · 9:16 · video diarsipkan/ })).toBeDisabled();
    expect(await confirm(0)).toBeDisabled();
  });

  it("offers a retry when the list cannot be loaded", async () => {
    listFails = true;
    const user = await openDialog();
    expect(await screen.findByText(/Server sibuk\./)).toBeInTheDocument();
    listFails = false;
    await user.click(screen.getByRole("button", { name: "Coba lagi" }));
    expect(await confirm(2)).toBeEnabled();
  });

  it("says so when there is no other clip", async () => {
    setClips([makeListClip("a")]);
    await openDialog();
    expect(await screen.findByText("Belum ada klip lain.")).toBeInTheDocument();
    expect(await confirm(0)).toBeDisabled();
  });

  it("ticks and clears a whole group without the blocked rows", async () => {
    const user = await openDialog();
    await confirm(2);
    await user.click(screen.getByRole("button", { name: "Pilih semua di Video ini" }));
    expect(row(/Klip d/)).toBeChecked();
    expect(row(/Klip e/)).not.toBeChecked();
    expect(await confirm(3)).toBeEnabled();
    await user.click(screen.getByRole("button", { name: "Kosongkan di Video ini" }));
    expect(await confirm(0)).toBeDisabled();
  });

  it("closes when all succeed, keeps the effects, and can be undone", async () => {
    const user = await openDialog();
    await user.click(await confirm(2));
    expect(await findNotice("Musik dipakai di 2 klip.")).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(patches).toEqual([
      { id: "b", audio: { ...AUDIO, sfx: [] } },
      { id: "c", audio: { ...AUDIO, sfx: [makeEffect("milik-c")] } },
    ]);

    clips.set("c", makeFullClip("c", { audio: makeAudio({ music_volume: 77 }) }));
    await user.click(screen.getByRole("button", { name: "Urungkan" }));
    expect(
      await findNotice("1 klip dikembalikan. 1 klip dilewati karena sudah diubah lagi."),
    ).toBeInTheDocument();
    expect(patches[2]).toEqual({ id: "b", audio: makeAudio() });
    expect(patches).toHaveLength(3);
  });

  it("cannot be closed while it works", async () => {
    let release = () => {};
    gate = new Promise((resolve) => { release = resolve; });
    const user = await openDialog();
    await user.click(await confirm(2));
    expect(await screen.findByRole("button", { name: "Memasang 1 dari 2..." })).toBeDisabled();
    expect(screen.getByRole("dialog").contains(document.activeElement)).toBe(true);
    await user.keyboard("{Escape}");
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Batal" })).toBeDisabled();
    expect(row(/Klip d/)).toBeDisabled();
    act(() => release());
    expect(await findNotice("Musik dipakai di 2 klip.")).toBeInTheDocument();
  });

  it("stays open on failure with the reason, and only the failed clip can go again", async () => {
    refuse = { c: "Lagu tidak ditemukan." };
    const user = await openDialog();
    await user.click(await confirm(2));
    const failed = await screen.findByRole("alert");
    expect(failed).toHaveTextContent("Lagu tidak ditemukan.");
    await waitFor(() => expect(row(/Klip b · 9:16 · sudah ada musik/)).not.toBeChecked());
    expect(row(/Klip c/)).toBeChecked();
    expect(screen.queryByRole("button", { name: "Urungkan" })).toBeNull();

    refuse = {};
    await user.click(await confirm(1));
    expect(await findNotice("Musik dipakai di 2 klip.")).toBeInTheDocument();
    expect(patches.map((p) => p.id)).toEqual(["b", "c"]);
  });

  it("tells what succeeded once a partly failed copy is closed", async () => {
    refuse = { c: "Lagu tidak ditemukan." };
    const user = await openDialog();
    await user.click(await confirm(2));
    await screen.findByRole("alert");
    await user.click(screen.getByRole("button", { name: "Tutup" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(await findNotice("Musik dipakai di 1 klip.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Urungkan" })).toBeInTheDocument();
  });

  it("finishes the work when the editor is left, and then offers no undo", async () => {
    let release = () => {};
    gate = new Promise((resolve) => { release = resolve; });
    refuse = { c: "Lagu tidak ditemukan." };
    const user = await openDialog();
    await user.click(await confirm(2));
    await screen.findByRole("button", { name: "Memasang 1 dari 2..." });
    act(() => screen.getByText("Keluar editor").click());
    act(() => release());
    expect(
      await findNotice("Musik dipakai di 1 klip. 1 klip gagal dipasangi musik."),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Urungkan" })).toBeNull();
  });

  it("hides versions that are being deleted", async () => {
    vi.spyOn(versionDelete, "useVersionDelete").mockReturnValue({
      hiddenIds: new Set(["b"]),
      requestDelete: async () => {},
      busyId: null,
      error: null,
      clearError: () => {},
    });
    await openDialog();
    expect(await confirm(1)).toBeEnabled();
    expect(screen.queryByRole("checkbox", { name: /Klip b/ })).toBeNull();
  });

  it("Escape closes only the dialog and gives focus back", async () => {
    const onWindowKey = vi.fn();
    window.addEventListener("keydown", onWindowKey);
    const user = await openDialog();
    await confirm(2);
    await user.keyboard("{Escape}");
    window.removeEventListener("keydown", onWindowKey);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(onWindowKey).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Pakai di klip lain" })).toHaveFocus();
    expect(within(document.body).queryByText(/Musik dipakai/)).toBeNull();
  });

  it("does not tick a clip that got its own music meanwhile", async () => {
    const own = makeAudio({ music: makeSong({ asset_id: "lagu-sendiri" }) });
    const user = await openDialog();
    await confirm(2);
    clips.set("b", makeFullClip("b", { audio: own }));
    list = list.map((clip) => (clip.id === "b" ? { ...clip, audio: own } : clip));
    refuse = { c: "Lagu tidak ditemukan." };
    await user.click(await confirm(2));
    expect(await screen.findByText(/sekarang sudah punya musik/)).toBeInTheDocument();
    refuse = {};
    await user.click(await confirm(1));
    await findNotice("Musik dipakai di 1 klip.");
    expect(patches.map((p) => p.id)).toEqual(["c"]);
  });

  it("tells the outcome when the editor is left while failures are showing", async () => {
    refuse = { c: "Lagu tidak ditemukan." };
    const user = await openDialog();
    await user.click(await confirm(2));
    await screen.findByRole("alert");
    act(() => screen.getByText("Keluar editor").click());
    expect(await findNotice("Musik dipakai di 1 klip. 1 klip gagal dipasangi musik.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Urungkan" })).toBeNull();
  });

  it("takes the undo away when the user leaves the clip", async () => {
    const user = await openDialog();
    await user.click(await confirm(2));
    expect(await screen.findByRole("button", { name: "Urungkan" })).toBeInTheDocument();
    act(() => screen.getByText("Keluar editor").click());
    await waitFor(() => expect(screen.queryByRole("button", { name: "Urungkan" })).toBeNull());
  });
});
