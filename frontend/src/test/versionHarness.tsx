import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, within } from "@testing-library/react";
import { StrictMode, type ReactElement, type ReactNode } from "react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { vi } from "vitest";
import type { ClipCrossItem, ClipCrossListResponse } from "../api/clips";
import { VersionDeleteProvider } from "../components/clipGroup/VersionDeleteProvider";
import { NoticeProvider } from "../components/notice/NoticeProvider";
import { NO_COVER, NO_SOURCE_LABEL } from "./clipFixtures";

export function makeGroupMembers(
  items: Array<{ id: string; aspect: string; status?: string }>,
) {
  return items.map((item) => ({
    id: item.id,
    aspect: item.aspect,
    status: item.status ?? "ready",
  }));
}

export function makeVersionClip(
  id: string,
  primaryId: string,
  members: ReturnType<typeof makeGroupMembers>,
  overrides: Partial<ClipCrossItem> = {},
): ClipCrossItem {
  return {
    id,
    project_id: "proj-1",
    kind: "single",
    aspect: overrides.aspect ?? "16:9",
    origin: "ai",
    rank: 2,
    score: 80,
    llm_score: 80,
    heatmap_bonus: 0,
    signal_bonus: 0,
    category: "insight",
    reason: "Alasan",
    pieces: [{ project_id: "proj-1", start: 0, end: 20 }],
    layout_segments: [],
    style_override: {},
    style: null,
    overlays: [],
    hook_text: `Hook ${id}`,
    hook_options: [],
    subtitles: [],
    captions: {},
    platform_uploads: {
      tiktok: { uploaded: false, uploaded_at: null },
      reels: { uploaded: false, uploaded_at: null },
      shorts: { uploaded: false, uploaded_at: null },
    },
    status: "ready",
    needs_rerender: false,
    output_path: null,
    created_at: "2026-12-28T10:00:00Z",
    updated_at: "2026-12-28T10:00:00Z",
    duration_sec: 20,
    project_title: "Project",
    project_content_type: "podcast",
    active_render_job: null,
    materials_status: "idle",
    materials_stale: false,
    ...NO_SOURCE_LABEL,
    ...NO_COVER,
    group: { primary_id: primaryId, members },
    ...overrides,
  };
}

export function makeVersionListResponse(
  items: ClipCrossItem[],
  overrides: Partial<ClipCrossListResponse> = {},
): ClipCrossListResponse {
  return {
    items,
    total: items.length,
    total_pages: items.length > 0 ? 1 : 0,
    page: 1,
    page_size: 20,
    status_counts: {
      proposed: 0,
      ready: items.length,
      approved: 0,
      rendering: 0,
      rendered: 0,
      render_failed: 0,
      rejected: 0,
    },
    ...overrides,
  };
}

export function createTestQueryClient() {
  return new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });
}

export function renderWithVersionDelete(
  ui: ReactElement,
  options?: { queryClient?: QueryClient; strict?: boolean },
) {
  const queryClient = options?.queryClient ?? createTestQueryClient();
  const content = (
    <QueryClientProvider client={queryClient}>
      <NoticeProvider>
        <VersionDeleteProvider>{ui}</VersionDeleteProvider>
      </NoticeProvider>
    </QueryClientProvider>
  );
  const Wrapper = ({ children }: { children: ReactNode }) =>
    options?.strict ? <StrictMode>{children}</StrictMode> : <>{children}</>;
  return {
    queryClient,
    ...render(<Wrapper>{content}</Wrapper>),
  };
}

export function jsonResp(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

export function emptyResp(status = 204) {
  return new Response(null, { status });
}

const DEFAULT_QUEUE = {
  paused: false,
  queued_count: 0,
  running_count: 0,
  ready_count: 0,
  running_clip_id: null,
  avg_render_sec: null,
  sample_count: 0,
  fallback_min_sec: 14,
  fallback_max_sec: 70,
};

export function stubCommonRoutes(
  onFetch: (url: string, init?: RequestInit) => Response | Promise<Response> | null,
) {
  const fetchMock = vi.fn((url: string, init?: RequestInit) => {
    const custom = onFetch(url, init);
    if (custom) return Promise.resolve(custom);
    if (url.startsWith("/api/system/health")) {
      return Promise.resolve(
        jsonResp({
          ffmpeg: true,
          ffmpeg_has_libass: true,
          ollama: true,
          ollama_model: true,
          whisper_model_cached: true,
          disk_free_gb: 20,
          data_dir: "tmp",
          db: true,
        }),
      );
    }
    if (url.startsWith("/api/system/render-queue")) return Promise.resolve(jsonResp(DEFAULT_QUEUE));
    if (url.startsWith("/api/system/platform-limits")) {
      return Promise.resolve(
        jsonResp({
          tiktok: { max_sec: 90, estimated: false, note: "" },
          reels: { max_sec: 90, estimated: false, note: "" },
          shorts: { max_sec: 90, estimated: false, note: "" },
        }),
      );
    }
    if (url.startsWith("/api/system/storage/summary")) {
      return Promise.resolve(jsonResp({ data_total_bytes: 0, disk_free_bytes: 1000, warnings: [] }));
    }
    if (url.startsWith("/api/projects/activity")) {
      return Promise.resolve(jsonResp({ processing: [], rendering: 0, queued: 0 }));
    }
    if (url.startsWith("/api/projects")) return Promise.resolve(jsonResp([]));
    return Promise.resolve(jsonResp(makeVersionListResponse([])));
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

export function renderPage(ui: ReactElement, initialEntry = "/") {
  const qc = createTestQueryClient();
  return {
    qc,
    ...render(
      <QueryClientProvider client={qc}>
        <NoticeProvider>
          <VersionDeleteProvider>
            <MemoryRouter initialEntries={[initialEntry]}>
              <Routes>
                <Route path="*" element={ui} />
              </Routes>
            </MemoryRouter>
          </VersionDeleteProvider>
        </NoticeProvider>
      </QueryClientProvider>,
    ),
  };
}

/** Opens the versions listed under a primary clip through its own toggle button. */
export function openVersions(primaryId: string) {
  const row = document.getElementById(`clip-${primaryId}`)!;
  fireEvent.click(within(row).getByRole("button", { name: /^\d+ versi: /, expanded: false }));
}
