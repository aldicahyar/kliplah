import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "@testing-library/react";
import { useRef, useState, type ReactElement } from "react";
import { vi } from "vitest";
import type { ClipPiece } from "../api/clips";
import type { BumperPreview, BumperVideoPrompts } from "../api/bumper";
import type { SavedBumperPreset } from "../api/bumperPresets";
import type { AssetOut } from "../api/system";
import type { SoundCatalog, SoundInfo } from "../editor/audio/soundCatalog";
import type { BumperPosition, Bumpers } from "../editor/bumper/bumperDoc";
import { reduceDoc, type DocContext, type EditAction } from "../editor/doc";
import { BumperLibrary } from "../editor/library/BumperLibrary";
import { bumperDocument, CARD, PIECES, PREVIEW } from "./bumperHelpers";
import type { CoverFramePin, CoverFrameSave } from "../api/cover";
import { advance, candidate, errorResponse, frameOut, jsonResponse, materials, sourceOut } from "./coverHelpers";
import { renderWithNotices } from "./noticeHarness";

export { errorResponse, jsonResponse };

export const VIDEO_ASSET: AssetOut = {
  id: "v1", type: "video", url: "/api/assets/v1/file", name: "pembuka", duration_sec: 6.26, width: 1280, height: 720, hidden: false,
};
export const DING: SoundInfo = {
  key: "builtin:ding", source: "builtin", id: "ding", kind: "sfx", name: "Ding", duration: 0.5, url: "/ding.mp3", hidden: false,
};
const OLD_SOUND: SoundInfo = { ...DING, key: "asset:old", source: "asset", id: "old", name: "Lama", hidden: true };
const SONG: SoundInfo = { ...DING, key: "asset:song", source: "asset", id: "song", kind: "music", name: "Lagu" };

type Reply = Response | Promise<Response>;

export const NO_PROMPT = { state: "idle" as const, message: null, updated_at: null, text: null };
export function videoPrompts(changes: Partial<BumperVideoPrompts> = {}): BumperVideoPrompts {
  return { intro: NO_PROMPT, outro: NO_PROMPT, ...changes };
}

const { pictures: _pictures, ...LOOK } = CARD;
export function saved(changes: Partial<SavedBumperPreset> = {}): SavedBumperPreset {
  return {
    id: "s1", name: "Kartu saya", position: "intro", bumper: { ...LOOK, text: "", pictures: [null] }, problem: null,
    created_at: "2026-12-30T09:00:00Z", updated_at: "2026-12-30T09:00:00Z", ...changes,
  };
}

/** What the server answers in a test; replace a field to change an answer. */
export function bumperServer() {
  const server = {
    /** Everything but the lists that are read when a panel opens. */
    posts: [] as string[],
    bodies: [] as unknown[],
    materials: materials(),
    suggest: (_path: string) => jsonResponse(CARD) as Reply,
    frame: () => jsonResponse(frameOut({ kind: "frame", project_id: "p1", source_t: 25, face: null, x: null, focus_y: null, zoom: 1 })) as Reply,
    source: (_body: unknown) => jsonResponse(sourceOut) as Reply,
    saveFrame: (body: CoverFrameSave) =>
      jsonResponse(candidate(body.base.source_t, { base: body.base, pinned: false })) as Reply,
    pinFrame: (body: CoverFramePin) =>
      jsonResponse(candidate(12, { id: body.candidate_id, pinned: body.pinned })) as Reply,
    preview: () => jsonResponse(PREVIEW) as Reply,
    videos: [VIDEO_ASSET] as AssetOut[],
    images: [] as AssetOut[],
    upload: () => jsonResponse({ ...VIDEO_ASSET, id: "new", name: "baru" }, 201) as Reply,
    collection: () => jsonResponse({ presets: [] }) as Reply,
    /** Saving to the collection, and changing or deleting what is in it. */
    store: (_call: string) => jsonResponse(saved({ name: "Baru" }), 201) as Reply,
    use: () => jsonResponse(CARD) as Reply,
    prompts: () => jsonResponse(videoPrompts()) as Reply,
    startPrompt: (_path: string) => jsonResponse(videoPrompts({ intro: { ...NO_PROMPT, state: "running" } }), 202) as Reply,
    /** How often the prompts were asked for. */
    promptReads: 0,
    random: () => jsonResponse({ ...CARD, preset: "majalah" }) as Reply,
    hide: () => new Response(null, { status: 204 }) as Reply,
  };
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const path = String(input);
    const method = init?.method ?? "GET";
    const rawBody = typeof init?.body === "string" ? init.body : undefined;
    if (method !== "GET") server.posts.push(`${method} ${path}`);
    if (rawBody !== undefined) server.bodies.push(JSON.parse(rawBody));
    if (path.startsWith("/api/bumper-presets")) return method === "GET" ? server.collection() : server.store(`${method} ${path}`);
    if (path.endsWith("/video-prompts")) {
      server.promptReads += 1;
      return server.prompts();
    }
    if (path.endsWith("/video-prompt")) return server.startPrompt(path);
    if (path.endsWith("/from-saved")) return server.use();
    if (path.endsWith("/random")) return server.random();
    if (method === "DELETE") return server.hide();
    if (path === "/api/assets") return server.upload();
    if (path.startsWith("/api/assets?type=video")) {
      const all = path.includes("include_hidden");
      return jsonResponse({ assets: server.videos.filter((asset) => all || !asset.hidden) });
    }
    if (path.startsWith("/api/assets")) return jsonResponse({ assets: server.images });
    if (path.endsWith("/suggest")) return server.suggest(path);
    if (path.endsWith("/bumpers/intro/preview") || path.endsWith("/bumpers/outro/preview")) return server.preview();
    if (path.endsWith("/cover/preview")) return server.preview();
    if (path.endsWith("/cover/frame")) return server.frame();
    if (path.endsWith("/cover/source")) return server.source(rawBody ? JSON.parse(rawBody) : undefined);
    if (path.endsWith("/cover/frames/save")) return server.saveFrame(rawBody ? JSON.parse(rawBody) : undefined);
    if (path.endsWith("/cover/frames/pin")) return server.pinFrame(rawBody ? JSON.parse(rawBody) : undefined);
    if (path.endsWith("/cover")) return jsonResponse(server.materials);
    return jsonResponse({ fonts: [] });
  });
  return server;
}

export interface BumperPanelOptions {
  open?: boolean;
  clipId?: string;
  projectId?: string | null;
  bumpers?: Bumpers | null;
  position?: BumperPosition;
  pieces?: ClipPiece[];
  aspect?: string;
  style?: Record<string, unknown>;
  sourceLabelOn?: boolean;
  locked?: boolean;
  playerTime?: number;
  playing?: boolean;
  bumperPreview?: BumperPreview | null;
  sampleRevision?: string;
  soundStatus?: SoundCatalog["status"];
}

/** What the tests read from the editor around the panel; `steps` counts what Undo would take back. */
export interface BumperLog {
  bumpers: Bumpers | null;
  steps: number;
  onShowBumper: ReturnType<typeof vi.fn>;
  flushNow: ReturnType<typeof vi.fn>;
  playFrom: ReturnType<typeof vi.fn>;
  pause: ReturnType<typeof vi.fn>;
  toggleSound: ReturnType<typeof vi.fn>;
  /** Replaces the bumpers from outside the panel, as Undo does. */
  put: (bumpers: Bumpers | null) => void;
}

const CTX: DocContext = { duration: 30, language: "id", boundaries: [], hasFacecam: false, autoLayout: null };

function PanelInEditor({ log, options }: { log: BumperLog; options: BumperPanelOptions }) {
  const { pieces = PIECES, aspect = "9:16", style = {} } = options;
  const [doc, setDoc] = useState(() =>
    bumperDocument({ bumpers: options.bumpers ?? null, pieces, aspect, style, source_label_on: options.sourceLabelOn ?? false }));
  const [position, setPosition] = useState<BumperPosition>(options.position ?? "intro");
  const docRef = useRef(doc);
  const draftRef = useRef(false);

  const show = (next: typeof doc) => {
    docRef.current = next;
    log.bumpers = next.bumpers;
    setDoc(next);
  };
  const apply = (action: EditAction): boolean => {
    const next = reduceDoc(docRef.current, action, CTX);
    const changed = next !== docRef.current;
    show(next);
    return changed;
  };
  const endStep = (changed: boolean) => {
    if (changed || draftRef.current) log.steps += 1;
    draftRef.current = false;
  };
  log.put = (bumpers) => show({ ...docRef.current, bumpers });

  if (options.open === false) return null;
  const clipId = options.clipId ?? "c1";
  return (
    <BumperLibrary
      key={clipId}
      clipId={clipId}
      projectId={options.projectId === undefined ? "p1" : options.projectId}
      doc={doc}
      clipS={pieces.reduce((sum, piece) => sum + piece.end - piece.start, 0)}
      projectStyle={{}}
      locked={options.locked ?? false}
      playerTime={options.playerTime ?? 0}
      playing={options.playing ?? false}
      sounds={{ status: options.soundStatus ?? "ready", list: options.soundStatus ? [] : [DING, OLD_SOUND, SONG], find: () => null, retry: () => {} }}
      audition={{ playingKey: null, toggle: log.toggleSound }}
      position={position}
      onPosition={setPosition}
      updatedAt="2026-12-30T10:00:00Z"
      sampleRevision={options.sampleRevision ?? "r1"}
      bumperPreview={options.bumperPreview === undefined ? PREVIEW : options.bumperPreview}
      onShowBumper={log.onShowBumper}
      flushNow={log.flushNow}
      playFrom={log.playFrom}
      pause={log.pause}
      dispatch={(action) => endStep(apply(action))}
      preview={(action) => {
        if (apply(action)) draftRef.current = true;
      }}
      commit={() => endStep(false)}
    />
  );
}

/** Needs fake timers: the panel is ready once its first questions are answered. */
export async function openBumpers(options: BumperPanelOptions = {}) {
  const log: BumperLog = {
    bumpers: options.bumpers ?? null, steps: 0, onShowBumper: vi.fn(), flushNow: vi.fn(async () => true), playFrom: vi.fn(),
    pause: vi.fn(), toggleSound: vi.fn(), put: () => {},
  };
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrap = (changes: BumperPanelOptions): ReactElement => (
    <QueryClientProvider client={client}>
      <PanelInEditor log={log} options={{ ...options, ...changes }} />
    </QueryClientProvider>
  );
  const view = renderWithNotices(wrap({}));
  await advance(0);
  return {
    log,
    /** Shows the same panel with other props; the document stays as it is. */
    change: async (changes: BumperPanelOptions) => {
      view.rerender(wrap(changes));
      await advance(0);
    },
    undoTo: (bumpers: Bumpers | null) => act(() => log.put(bumpers)),
  };
}

/** An answer that arrives when the test says so. */
export function later() {
  let resolve: (response: Response) => void = () => {};
  const reply = new Promise<Response>((done) => {
    resolve = done;
  });
  return { reply, answer: (response: Response) => act(async () => resolve(response)) };
}
