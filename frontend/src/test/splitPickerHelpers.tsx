import { fireEvent, screen } from "@testing-library/react";
import { vi } from "vitest";
import type { SplitShot, SplitShots } from "../api/split";
import { canvasFor } from "../editor/canvas";
import { SplitPicker, type SplitPickerProps } from "../editor/split/SplitPicker";
import type { LayoutSegment } from "../lib/layoutEdit";
import type { FaceBox } from "../lib/peopleSplit";
import { renderWithQuery } from "./renderWithQuery";

export const LEFT: FaceBox = { x0: 0.175, y0: 0.34, x1: 0.225, y1: 0.46 };
export const RIGHT: FaceBox = { x0: 0.775, y0: 0.34, x1: 0.825, y1: 0.46 };
export const shot = (id: number, start: number, end: number, similar: number[] = []): SplitShot => ({
  id, start, end, similar, picture_url: `/api/clips/clip-1/split/shots/${id}/picture?v=a`,
});
export const SHOTS = [shot(0, 0, 4, [2]), shot(1, 4, 6), shot(2, 6, 20, [0])];
export const found = (shots: SplitShot[] = SHOTS): SplitShots => ({ state: "idle", message: null, shots });
export const SEARCHING: SplitShots = { state: "running", message: null, shots: null };
export const WHOLE: LayoutSegment = {
  start: 0, end: 20, layout: "fit_blur", params: {}, piece_index: 0, user_override: false,
};

export type Answer = unknown | (() => Promise<Response> | Response);

/** Answers of the server by path and method; change them during a test to let time pass. */
export interface SplitServer {
  frame: Answer;
  people: Answer;
  shots: Answer;
  start: Answer;
}

export const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
export const failing = (message: string) => () => json({ error: { code: "X", message } }, 500);

export function mockSplitServer(changes: Partial<SplitServer> = {}) {
  const server: SplitServer = {
    frame: {
      base: { kind: "frame", project_id: "proj-1", source_t: 2, zoom: 1 },
      source_url: "/api/clips/clip-1/cover/source/0123456789abcdef", source_w: 1920, source_h: 1080,
    },
    people: { faces: [LEFT, RIGHT] },
    shots: found(),
    start: SEARCHING,
    ...changes,
  };
  const asked: string[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const path = String(input);
    const method = init?.method ?? "GET";
    asked.push(`${method} ${path} ${typeof init?.body === "string" ? init.body : ""}`.trim());
    const pick = () => {
      if (path.endsWith("/cover/frame")) return server.frame;
      if (path.endsWith("/split/people")) return server.people;
      if (path.endsWith("/split/shots")) return method === "POST" ? server.start : server.shots;
      return {};
    };
    const answer = pick();
    return typeof answer === "function" ? answer() : json(answer);
  });
  return { server, asked };
}

export function renderPicker(changes: Partial<SplitPickerProps> = {}) {
  const onApply = vi.fn();
  const onClose = vi.fn();
  const props: SplitPickerProps = {
    clipId: "clip-1",
    pieces: [{ project_id: "proj-1", start: 0, end: 20 }],
    segment: WHOLE,
    segments: [WHOLE],
    at: 2,
    outputCanvas: canvasFor("9:16"),
    onApply,
    onClose,
    ...changes,
  };
  const view = renderWithQuery(<SplitPicker {...props} />);
  return { ...view, onApply, onClose };
}

/** The first window of a run is slow to appear on a busy computer. */
export const PATIENT = { timeout: 5000 };
export const faceButton = (n: number) => screen.findByRole("button", { name: `Orang terdeteksi ${n}` }, PATIENT);

/** The picture once it is there, 960 x 540 on screen: half the size of its source. */
export async function findPicture(): Promise<HTMLElement> {
  const picture = await screen.findByRole("group", { name: "Gambar untuk memilih orang" }, PATIENT);
  vi.spyOn(picture, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 960, 540));
  return picture;
}

export const clickAt = (picture: HTMLElement, x: number, y: number) =>
  fireEvent.click(picture, { clientX: x * 960, clientY: y * 540, detail: 1 });
