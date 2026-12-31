import type { ReactElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { DEFAULT_AUDIO } from "../editor/audio/clipAudio";
import type { EditDoc } from "../editor/doc";
import { renderWithNotices } from "./noticeHarness";

export function makeSourceDoc(label: Record<string, unknown> = {}, overrides: Partial<EditDoc> = {}): EditDoc {
  return {
    aspect: "9:16",
    pieces: [{ project_id: "proj-1", start: 0, end: 12 }],
    hook_text: "",
    hook_marks: [],
    subtitles: [],
    overlays: [],
    effects: [],
    audio: DEFAULT_AUDIO,
    layout_segments: [
      { start: 0, end: 12, layout: "fit_blur", params: { y: 0, scale: 1 }, piece_index: 0, user_override: true },
    ],
    source_label_on: true,
    source_credit_on: true,
    cover: null,
    bumpers: null,
    style: { source_label: label },
    ...overrides,
  };
}

export function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } });
}

export function renderWithApp(ui: ReactElement) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrap = (node: ReactElement) => <QueryClientProvider client={client}>{node}</QueryClientProvider>;
  const view = renderWithNotices(wrap(ui));
  return { ...view, rerender: (node: ReactElement) => view.rerender(wrap(node)) };
}

/** jsdom has no layout, so gestures need the boxes spelled out. */
export function mockRect(el: Element | null, left: number, top: number, width: number, height: number): void {
  if (!el) throw new Error("element to measure is missing");
  Object.defineProperty(el, "getBoundingClientRect", {
    configurable: true,
    value: () => ({ left, top, right: left + width, bottom: top + height, width, height }),
  });
}
