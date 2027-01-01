import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, screen } from "@testing-library/react";
import { useRef, useState, type ReactElement } from "react";
import { vi } from "vitest";
import type { ClipPiece } from "../api/clips";
import type {
  CoverCandidate, CoverFrame, CoverFramePin, CoverFrameSave, CoverMaterials, CoverPreview, CoverSource, FrameBase,
} from "../api/cover";
import type { AssetOut } from "../api/system";
import { isCardCover, withBase, type ClassicCoverSpec, type CoverBase, type CoverSpec } from "../editor/cover/coverDoc";
import { reduceDoc, type DocContext, type EditAction } from "../editor/doc";
import { CoverLibrary } from "../editor/library/CoverLibrary";
import { renderWithNotices } from "./noticeHarness";
import { makeSourceDoc } from "./sourceLabelHelpers";

export const FRAME_BASE = { kind: "frame", project_id: "p1", source_t: 12, zoom: 1 } satisfies FrameBase;
export const frameOut = (base: FrameBase = FRAME_BASE): CoverFrame => ({
  base,
  source_url: "/api/clips/c1/cover/source/0123456789abcdef",
  source_w: 1920,
  source_h: 1080,
});
export const sourceOut: CoverSource = {
  source_url: "/api/clips/c1/cover/source/0123456789abcdef",
  source_w: 1920,
  source_h: 1080,
};
export const COVER: ClassicCoverSpec = withBase(null, FRAME_BASE);
export const PIECES: ClipPiece[] = [{ project_id: "p1", start: 10, end: 40 }];
export const PREVIEW: CoverPreview = {
  url: "/api/clips/c1/cover/preview/0123456789abcdef", text_covers_face: false, x: 0.4, focus_y: 0.7, can_move_x: true,
  can_move_y: true, pictures: [],
};

/** Narrows a logged cover to its classic picture base for strict test assertions. */
export function coverBase(cover: CoverSpec | null): CoverBase | null {
  return cover === null || isCardCover(cover) ? null : cover.base;
}

const IDLE = { state: "idle" as const, message: null, updated_at: null };

/** Materials of a clip for which nothing was made yet; `changes` replace whole parts. */
export function materials(changes: Partial<CoverMaterials> = {}): CoverMaterials {
  return {
    frames: { ...IDLE, items: [] },
    texts: { ...IDLE, main: [], small: [], note: null },
    image_prompt: { ...IDLE, text: null },
    ...changes,
  };
}

export function candidate(source_t: number, changes: Partial<CoverCandidate> = {}): CoverCandidate {
  const id = String(source_t).padStart(16, "0");
  return {
    id,
    base: { ...FRAME_BASE, source_t },
    url: `/api/clips/c1/cover/candidates/${id}`,
    object_x: 0.25,
    object_y: 0.5,
    pinned: false,
    ...changes,
  };
}

export function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

export function errorResponse(message: string, status = 409): Response {
  return jsonResponse({ error: { code: "INVALID_STATE", message } }, status);
}

type Reply = Response | Promise<Response>;

/** What the server answers in a test; replace a field to change an answer. */
export function coverServer() {
  const server = {
    calls: [] as string[],
    bodies: [] as unknown[],
    materials: () => jsonResponse(materials()) as Reply,
    start: (_job: string) => jsonResponse(materials(), 202) as Reply,
    frame: () => jsonResponse(frameOut()) as Reply,
    source: (_body: unknown) => jsonResponse(sourceOut) as Reply,
    saveFrame: (body: CoverFrameSave) =>
      jsonResponse(candidate(body.base.source_t, { base: body.base, pinned: false })) as Reply,
    pinFrame: (body: CoverFramePin) =>
      jsonResponse(candidate(12, { id: body.candidate_id, pinned: body.pinned })) as Reply,
    preview: () => jsonResponse(PREVIEW) as Reply,
    image: () => new Response("jpeg") as Reply,
    assets: [] as Partial<AssetOut>[],
    upload: () => jsonResponse({ id: "new", type: "image", url: "/new.png", name: "baru.png", hidden: false, width: 800, height: 800 }, 201) as Reply,
  };
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const path = String(input);
    const method = init?.method ?? "GET";
    if (path.startsWith("/api/assets")) return method === "POST" ? server.upload() : jsonResponse({ assets: server.assets });
    const part = /^\/api\/clips\/\w+\/cover(.*)$/.exec(path)?.[1];
    if (part === undefined) return jsonResponse({ fonts: [] });
    server.calls.push(`${method} ${part}`);
    const rawBody = typeof init?.body === "string" ? init.body : undefined;
    if (rawBody !== undefined) server.bodies.push(JSON.parse(rawBody));
    if (part === "/frame") return server.frame();
    if (part === "/source") return server.source(rawBody ? JSON.parse(rawBody) : undefined);
    if (part === "/frames/save") return server.saveFrame(rawBody ? JSON.parse(rawBody) : undefined);
    if (part === "/frames/pin") return server.pinFrame(rawBody ? JSON.parse(rawBody) : undefined);
    if (part === "/preview") return server.preview();
    if (part === "/image") return server.image();
    return method === "POST" ? server.start(part.slice(1)) : server.materials();
  });
  return server;
}

export interface PanelOptions {
  open?: boolean;
  clipId?: string;
  projectId?: string | null;
  cover?: CoverSpec | null;
  pieces?: ClipPiece[];
  aspect?: string;
  style?: Record<string, unknown>;
  projectStyle?: Record<string, unknown>;
  locked?: boolean;
  playerTime?: number;
  sourceLabelText?: string;
  updatedAt?: string;
  sampleRevision?: string;
  coverPreview?: CoverPreview | null;
}

/** What the tests read from the editor around the panel; `steps` counts what Undo would take back. */
export interface EditorLog {
  cover: CoverSpec | null;
  steps: number;
  onShowCover: () => void;
  flushNow: () => Promise<boolean>;
}

const CTX: DocContext = { duration: 30, language: "id", boundaries: [], hasFacecam: false, autoLayout: null };

function PanelInEditor({ log, options }: { log: EditorLog; options: PanelOptions }) {
  const { cover = COVER, pieces = PIECES, aspect = "9:16", style = {} } = options;
  const [doc, setDoc] = useState(() => makeSourceDoc({}, { cover, pieces, aspect, style }));
  const docRef = useRef(doc);
  const draftRef = useRef(false);

  const apply = (action: EditAction): boolean => {
    const next = reduceDoc(docRef.current, action, CTX);
    const changed = next !== docRef.current;
    docRef.current = next;
    log.cover = next.cover;
    setDoc(next);
    return changed;
  };
  const endStep = (changed: boolean) => {
    if (changed || draftRef.current) log.steps += 1;
    draftRef.current = false;
  };

  if (options.open === false) return null;
  const clipId = options.clipId ?? "c1";
  return (
    <CoverLibrary
      key={clipId}
      clipId={clipId}
      projectId={options.projectId === undefined ? "p1" : options.projectId}
      doc={doc}
      projectStyle={options.projectStyle ?? {}}
      sourceLabelText={options.sourceLabelText ?? "YT: Budi"}
      updatedAt={options.updatedAt ?? "2026-12-29T10:00:00Z"}
      sampleRevision={options.sampleRevision ?? ""}
      locked={options.locked ?? false}
      playerTime={options.playerTime ?? 0}
      coverPreview={options.coverPreview === undefined ? PREVIEW : options.coverPreview}
      onShowCover={log.onShowCover}
      flushNow={log.flushNow}
      dispatch={(action) => endStep(apply(action))}
      preview={(action) => {
        if (apply(action)) draftRef.current = true;
      }}
      commit={() => endStep(false)}
    />
  );
}

/** Needs fake timers: the panel is ready once its first question is answered. */
export async function openPanel(options: PanelOptions = {}) {
  const log: EditorLog = {
    cover: options.cover === undefined ? COVER : options.cover, steps: 0, onShowCover: vi.fn(), flushNow: vi.fn(async () => true),
  };
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrap = (changes: PanelOptions): ReactElement => (
    <QueryClientProvider client={client}>
      <PanelInEditor log={log} options={{ ...options, ...changes }} />
    </QueryClientProvider>
  );
  const view = renderWithNotices(wrap({}));
  await advance(0);
  return {
    log,
    /** Shows the same panel with other props; the document stays as it is. */
    change: async (changes: PanelOptions) => {
      view.rerender(wrap(changes));
      await advance(0);
    },
  };
}

/** A little past `ms`: an answer that arrives exactly then still has to reach the component. */
export const advance = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms + 5));

export const button = (name: string | RegExp) => screen.getByRole("button", { name });
export const queryButton = (name: string | RegExp) => screen.queryByRole("button", { name });

export async function press(name: string | RegExp): Promise<void> {
  fireEvent.click(button(name));
  await advance(0);
}
