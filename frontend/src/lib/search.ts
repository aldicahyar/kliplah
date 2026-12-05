import { fetchClips, type ClipCrossItem } from "../api/clips";
import type { ProjectSummary } from "../api/projects";

export const MAX_SEARCH_GROUP_RESULTS = 8;
export const SEARCH_CLIP_PAGE_SIZE = 100;
const SEARCH_MAX_PAGES = 100;

export interface SearchRouteItem {
  to: string;
  label: string;
  keywords?: string;
}

export interface SearchHit {
  key: string;
  id: string;
  group: "projects" | "clips" | "pages";
  title: string;
  meta: string;
  to: string;
  score: number;
}

export interface SearchGroups {
  projects: SearchHit[];
  clips: SearchHit[];
  pages: SearchHit[];
}

const URL_ONLY_RE = /^https?:\/\/\S+$/i;

const CLIP_STATUS_SEARCH_META: Record<string, { route: string; label: string }> = {
  proposed: { route: "/tinjau", label: "Antrean tinjau" },
  ready: { route: "/siap-render", label: "Siap render" },
  approved: { route: "/siap-render", label: "Siap render" },
  rendering: { route: "/selesai", label: "Sedang render" },
  rendered: { route: "/selesai", label: "Selesai render" },
  render_failed: { route: "/selesai", label: "Render gagal" },
  rejected: { route: "/ditolak", label: "Ditolak" },
};

const PROJECT_STATUS_SEARCH_LABELS: Record<string, string> = {
  queued: "Menunggu",
  processing: "Diproses",
  awaiting_moments: "Menunggu Momen",
  ready: "Siap",
  failed: "Gagal",
};

/** Folds case and NFD diacritics for accent- and case-insensitive search. */
export function normalizeSearchText(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim();
}

function tokenizeQuery(query: string): string[] {
  const normalized = normalizeSearchText(query);
  return normalized ? normalized.split(/\s+/).filter(Boolean) : [];
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function scoreCandidate(
  tokens: string[],
  rawQueryNorm: string,
  primary: string,
  secondaries: string[],
): number | null {
  const primaryNorm = normalizeSearchText(primary);
  const secondaryNorms = secondaries.map(normalizeSearchText).filter(Boolean);
  const combinedNorm = [primaryNorm, ...secondaryNorms].filter(Boolean).join(" ");

  if (tokens.length === 0) {
    return 0;
  }

  for (const token of tokens) {
    if (!combinedNorm.includes(token)) {
      return null;
    }
  }

  let score = 0;
  if (primaryNorm === rawQueryNorm) {
    score += 240;
  } else if (primaryNorm.startsWith(rawQueryNorm)) {
    score += 120;
  }

  for (const token of tokens) {
    const wordBoundary = new RegExp(`(?:^|\\s)${escapeRegExp(token)}`);
    if (wordBoundary.test(primaryNorm)) {
      score += 45;
    } else if (primaryNorm.includes(token)) {
      score += 25;
    } else {
      score += 10;
    }
  }

  return score;
}

/** Resolves human-readable project label, avoiding raw URL fallback when possible. */
export function resolveProjectSearchTitle(project: ProjectSummary): string {
  const title = project.title?.trim() ?? "";
  const url = project.youtube_url?.trim() ?? "";
  if (title && title !== url && !URL_ONLY_RE.test(title)) {
    return title;
  }
  const filename = project.original_filename?.trim();
  if (filename) {
    return filename;
  }
  return project.source_type === "youtube" ? "Memuat judul..." : "Project tanpa judul";
}

export function resolveClipTarget(clip: ClipCrossItem): { route: string; label: string } {
  return (
    CLIP_STATUS_SEARCH_META[clip.status] ?? {
      route: "/tinjau",
      label: clip.status,
    }
  );
}

/** Sequentially fetches all pages from GET /api/clips (100/page) until exhausted. */
export async function fetchAllClipsForSearch(signal?: AbortSignal): Promise<ClipCrossItem[]> {
  const collected: ClipCrossItem[] = [];
  for (let page = 1; page <= SEARCH_MAX_PAGES; page += 1) {
    const response = await fetchClips(
      {
        page,
        page_size: SEARCH_CLIP_PAGE_SIZE,
        sort: "created_desc",
      },
      signal,
    );
    const items = Array.isArray(response.items) ? response.items : [];
    collected.push(...items);
    if (items.length < SEARCH_CLIP_PAGE_SIZE || items.length === 0) {
      break;
    }
    if (typeof response.total === "number" && collected.length >= response.total) {
      break;
    }
  }
  return collected;
}

/** Filters, ranks, and caps (<= 8 per group) projects, clips, and navigation routes. */
export function buildSearchGroups(
  query: string,
  corpus: {
    routes: readonly SearchRouteItem[];
    projects: ProjectSummary[];
    clips: ClipCrossItem[];
  },
): SearchGroups {
  const tokens = tokenizeQuery(query);
  const rawNorm = normalizeSearchText(query);

  const projectHits: SearchHit[] = [];
  for (const project of corpus.projects) {
    const title = resolveProjectSearchTitle(project);
    const statusLabel = PROJECT_STATUS_SEARCH_LABELS[project.status] ?? project.status;
    const score = scoreCandidate(tokens, rawNorm, title, [
      project.channel ?? "",
      project.original_filename ?? "",
      project.content_type ?? "",
      statusLabel,
    ]);
    if (score === null) continue;
    const metaParts = [project.channel?.trim(), statusLabel].filter(Boolean);
    projectHits.push({
      key: `project:${project.id}`,
      id: project.id,
      group: "projects",
      title,
      meta: metaParts.join(" · "),
      to: `/?highlight=${encodeURIComponent(project.id)}`,
      score,
    });
  }

  const clipHits: SearchHit[] = [];
  for (const clip of corpus.clips) {
    const title =
      clip.hook_text?.trim() ||
      (Array.isArray(clip.hook_options) ? clip.hook_options.find(Boolean)?.trim() : "") ||
      "Klip tanpa judul";
    const statusMeta = resolveClipTarget(clip);
    const projectTitle = clip.project_title?.trim() || "Tanpa nama project";
    const hookOpts = Array.isArray(clip.hook_options) ? clip.hook_options : [];
    const score = scoreCandidate(tokens, rawNorm, title, [
      ...hookOpts,
      projectTitle,
      statusMeta.label,
    ]);
    if (score === null) continue;
    clipHits.push({
      key: `clip:${clip.id}`,
      id: clip.id,
      group: "clips",
      title,
      meta: `${projectTitle} · ${statusMeta.label}`,
      to: `${statusMeta.route}?highlight=${encodeURIComponent(clip.id)}`,
      score,
    });
  }

  const pageHits: SearchHit[] = [];
  for (const route of corpus.routes) {
    const score = scoreCandidate(tokens, rawNorm, route.label, [
      route.to,
      route.keywords ?? "",
    ]);
    if (score === null) continue;
    pageHits.push({
      key: `page:${route.to}`,
      id: route.to,
      group: "pages",
      title: route.label,
      meta: route.to,
      to: route.to,
      score,
    });
  }

  const sortHits = (hits: SearchHit[]) =>
    hits
      // an empty query keeps the corpus order (newest first) instead of A-Z (Minor)
      .sort((a, b) => b.score - a.score || (tokens.length > 0 ? a.title.localeCompare(b.title) : 0))
      .slice(0, MAX_SEARCH_GROUP_RESULTS);

  return {
    projects: sortHits(projectHits),
    clips: sortHits(clipHits),
    pages: sortHits(pageHits),
  };
}
