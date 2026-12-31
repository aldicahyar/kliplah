import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { KeywordAiState } from "../api/keywords";
import { DEFAULT_AUDIO } from "../editor/audio/clipAudio";
import { reduceDoc, type DocContext, type EditDoc } from "../editor/doc";
import { KeywordAi } from "../editor/library/keyword/KeywordAi";

const CTX: DocContext = { duration: 10, language: "id", boundaries: [], hasFacecam: false, autoLayout: null };
const DOC: EditDoc = {
  aspect: "9:16", hook_text: "Beras mahal", hook_marks: [], pieces: [], layout_segments: [], effects: [],
  overlays: [], audio: DEFAULT_AUDIO, source_label_on: false, source_credit_on: false, cover: null, bumpers: null,
  style: { subtitle: { mode: "keyword" } },
  subtitles: [
    { id: 1, start: 0, end: 2, text: "harga beras naik", marks: [{ i: 0, by: "auto" }] },
    { id: 2, start: 2, end: 4, text: "warga resah" },
  ],
};
const IDLE: KeywordAiState = { state: "idle", checked: 0, total: 0, message: null, result: null };
const RESULT = {
  lines: [
    { id: 1, text: "harga beras naik", marks: [1, 2] },
    { id: 2, text: "warga resah", marks: [1] },
  ],
  hook_marks: [], hook_text: "Beras mahal", checked: 2, total: 2,
};
const DONE: KeywordAiState = { ...IDLE, result: RESULT };
const RUNNING: KeywordAiState = { ...IDLE, state: "running", checked: 40, total: 194 };

let server: KeywordAiState | "error" = IDLE;
const calls: { method: string; body: unknown }[] = [];
let doc = DOC;

function answer(init?: RequestInit): Promise<Response> {
  const method = init?.method ?? "GET";
  calls.push({ method, body: init?.body ? JSON.parse(String(init.body)) : null });
  if (server === "error") {
    return Promise.resolve(Response.json({ error: { code: "X", message: "Server sibuk." } }, { status: 500 }));
  }
  if (method === "POST") server = RUNNING;
  if (method === "DELETE") server = IDLE;
  return Promise.resolve(Response.json(server));
}

function Harness({ start, locked }: { start: EditDoc; locked: boolean }) {
  const [state, setState] = useState(start);
  doc = state;
  return (
    <>
      <KeywordAi
        clipId="clip-1" doc={state} ctx={CTX} locked={locked}
        dispatch={(action) => setState((old) => reduceDoc(old, action, CTX))}
      />
      <button type="button" onClick={() => setState(start)}>Urungkan</button>
    </>
  );
}

const tick = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
async function open(state: typeof server, { start = DOC, locked = false } = {}) {
  server = state;
  const view = render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <Harness start={start} locked={locked} />
    </QueryClientProvider>,
  );
  await tick(20);
  return view;
}
const button = (name: string) => screen.getByRole("button", { name });
const click = async (name: string) => {
  fireEvent.click(button(name));
  await tick(20);
};
const countOf = (method: string) => calls.filter((call) => call.method === method).length;

beforeEach(() => {
  calls.length = 0;
  vi.useFakeTimers();
  vi.stubGlobal("fetch", vi.fn((_url: string, init?: RequestInit) => answer(init)));
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("asks about the texts on screen, shows the progress and can be cancelled", async () => {
  await open(IDLE, { start: { ...DOC, hook_text: "Belum disimpan" } });
  expect(screen.getByText("Berjalan di latar. Bisa beberapa menit untuk klip panjang.")).toBeInTheDocument();
  await click("Cari dengan AI");
  expect(calls[1]).toEqual({
    method: "POST",
    body: {
      lines: [
        { id: 1, text: "harga beras naik", language: "id" },
        { id: 2, text: "warga resah", language: "id" },
      ],
      hook_text: "Belum disimpan",
    },
  });
  expect(screen.getByRole("status")).toHaveTextContent("AI memeriksa 40 dari 194 baris");
  await click("Batalkan");
  expect(calls.at(-1)?.method).toBe("DELETE");
  expect(button("Cari dengan AI")).toBeEnabled();
});

it("asks every second while the search runs, and not after it", async () => {
  await open(RUNNING);
  await tick(3000);
  expect(countOf("GET")).toBe(4);
  server = DONE;
  await tick(1000);
  expect(screen.getByText("Usulan AI siap: 2 kata")).toBeInTheDocument();
  const asked = countOf("GET");
  await tick(10_000);
  expect(countOf("GET")).toBe(asked);
});

it("asks every five seconds after a failed question", async () => {
  await open("error");
  expect(screen.getByRole("alert")).toHaveTextContent("Keadaan pencarian AI tidak bisa dimuat.");
  await tick(4000);
  expect(countOf("GET")).toBe(1);
  server = IDLE;
  await tick(1100);
  expect(button("Cari dengan AI")).toBeEnabled();
});

it("changes the clip only when the result is taken, and offers it again after undo", async () => {
  await open(DONE);
  expect(doc).toBe(DOC);
  await click("Pakai");
  expect(doc.subtitles.map((line) => line.marks?.map((mark) => mark.i))).toEqual([[1, 2], [1]]);
  expect(screen.getByText("Usulan AI sudah dipakai.")).toBeInTheDocument();
  expect(button("Cari lagi")).toBeEnabled();
  expect(countOf("DELETE")).toBe(0);
  await click("Urungkan");
  expect(button("Pakai")).toBeEnabled();
});

it("says how many lines changed since, and discards on request", async () => {
  const [first, second] = DOC.subtitles;
  await open(DONE, { start: { ...DOC, subtitles: [first, { ...second, text: "warga sangat resah" }] } });
  expect(screen.getByText("Usulan AI siap: 1 kata, 1 baris dilewati karena teksnya berubah")).toBeInTheDocument();
  await click("Buang");
  expect(button("Cari dengan AI")).toBeEnabled();
  expect(doc.subtitles[0].marks).toEqual([{ i: 0, by: "auto" }]);
});

it("does not call a result used when all its lines changed", async () => {
  await open(DONE, { start: { ...DOC, subtitles: DOC.subtitles.map((l) => ({ ...l, text: `${l.text} sekali` })) } });
  expect(screen.getByText("Usulan AI tidak cocok lagi karena teks barisnya sudah berubah.")).toBeInTheDocument();
  expect(button("Cari lagi")).toBeEnabled();
});

const withLines = (lines: typeof RESULT.lines): KeywordAiState => ({ ...DONE, result: { ...RESULT, lines } });

it("says when taking the result only removes automatic marks", async () => {
  await open(withLines([{ id: 1, text: "harga beras naik", marks: [] }]));
  expect(screen.getByText("Usulan AI siap: 0 kata, 1 tanda otomatis dilepas")).toBeInTheDocument();
});

it("does not call a result used when the user marked its lines", async () => {
  const [first, second] = DOC.subtitles;
  await open(DONE, {
    start: { ...DOC, subtitles: [first, second].map((l) => ({ ...l, marks: [{ i: 0, by: "user" }] })) },
  });
  expect(screen.getByText("Tidak ada yang diubah: barisnya sudah Anda tandai.")).toBeInTheDocument();
});

it("says when the AI found nothing", async () => {
  await open(withLines([{ id: 2, text: "warga resah", marks: [] }]));
  expect(screen.getByText("AI tidak menemukan kata yang cocok.")).toBeInTheDocument();
});

it("offers a partial result together with what the server says about it", async () => {
  const message = "AI berhenti di tengah. Usulan dari 2 baris tetap bisa dipakai.";
  await open({ ...DONE, state: "failed", message });
  expect(screen.getByRole("alert")).toHaveTextContent(message);
  expect(button("Pakai")).toBeEnabled();
  expect(button("Coba lagi")).toBeEnabled();
});

it("a failure without a result can be tried again", async () => {
  await open({ ...IDLE, state: "failed", message: "AI tidak bisa dihubungi." });
  expect(screen.getByRole("alert")).toHaveTextContent("AI tidak bisa dihubungi.");
  await click("Coba lagi");
  expect(countOf("POST")).toBe(1);
});

it("shows why a search could not start", async () => {
  await open(IDLE);
  server = "error";
  await click("Cari dengan AI");
  expect(screen.getByRole("alert")).toHaveTextContent("Server sibuk.");
});

it("shows the state of the server when the editor is opened again", async () => {
  const view = await open(RUNNING);
  view.unmount();
  await open(DONE);
  expect(button("Pakai")).toBeEnabled();
});

it("is locked while the clip renders", async () => {
  await open(DONE, { locked: true });
  expect(button("Pakai")).toBeDisabled();
  expect(button("Buang")).toBeDisabled();
});
