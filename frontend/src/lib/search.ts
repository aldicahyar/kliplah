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
  titleRanges: Array<[number, number]>;
}

export type SearchScope = "all" | "projects" | "clips";

export interface SearchGroups {
  projects: SearchHit[];
  clips: SearchHit[];
  pages: SearchHit[];
}

interface IndexedCandidate {
  key: string;
  id: string;
  group: "projects" | "clips" | "pages";
  title: string;
  meta: string;
  to: string;
  primaryNorm: string;
  combinedNorm: string;
}

export interface SearchIndex {
  projects: IndexedCandidate[];
  clips: IndexedCandidate[];
  pages: IndexedCandidate[];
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

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function parseSearchQuery(raw: string): { scope: SearchScope; text: string } {
  const trimmed = raw.trimStart();
  const match = /^(klip|project):(.*)$/is.exec(trimmed);
  if (match) {
    const prefix = match[1].toLowerCase();
    const rest = match[2].trimStart();
    return {
      scope: prefix === "klip" ? "clips" : "projects",
      text: rest,
    };
  }
  return { scope: "all", text: raw };
}

export function highlightRanges(title: string, tokens: string[]): Array<[number, number]> {
  const validTokens = tokens.filter(Boolean);
  if (!title || validTokens.length === 0) {
    return [];
  }

  const normPositions: Array<{ start: number; end: number }> = [];
  let normText = "";
  for (let i = 0; i < title.length; ) {
    const cp = title.codePointAt(i) ?? 0;
    const charLen = cp > 0xffff ? 2 : 1;
    const ch = title.slice(i, i + charLen);
    const folded = ch
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase();
    for (let j = 0; j < folded.length; j += 1) {
      normText += folded[j];
      normPositions.push({ start: i, end: i + charLen });
    }
    i += charLen;
  }

  const rawRanges: Array<[number, number]> = [];
  for (const token of validTokens) {
    let pos = normText.indexOf(token);
    while (pos !== -1) {
      const first = normPositions[pos];
      const last = normPositions[pos + token.length - 1];
      if (first && last) {
        rawRanges.push([first.start, last.end]);
      }
      pos = normText.indexOf(token, pos + 1);
    }
  }

  if (rawRanges.length === 0) {
    return [];
  }

  rawRanges.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const merged: Array<[number, number]> = [rawRanges[0]];
  for (let i = 1; i < rawRanges.length; i += 1) {
    const prev = merged[merged.length - 1];
    const curr = rawRanges[i];
    if (curr[0] <= prev[1]) {
      prev[1] = Math.max(prev[1], curr[1]);
    } else {
      merged.push(curr);
    }
  }
  return merged;
}

function scorePreNormalized(
  tokens: string[],
  rawQueryNorm: string,
  primaryNorm: string,
  combinedNorm: string,
): number | null {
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

function buildCandidate(
  base: Omit<IndexedCandidate, "primaryNorm" | "combinedNorm">,
  secondaries: string[],
): IndexedCandidate {
  const primaryNorm = normalizeSearchText(base.title);
  const secondaryNorms = secondaries.map(normalizeSearchText).filter(Boolean);
  return {
    ...base,
    primaryNorm,
    combinedNorm: [primaryNorm, ...secondaryNorms].filter(Boolean).join(" "),
  };
}

/** Builds a pre-normalized search index once per corpus update. */
export function buildSearchIndex(corpus: {
  routes: readonly SearchRouteItem[];
  projects: ProjectSummary[];
  clips: ClipCrossItem[];
}): SearchIndex {
  const projects: IndexedCandidate[] = corpus.projects.map((project) => {
    const title = resolveProjectSearchTitle(project);
    const statusLabel = PROJECT_STATUS_SEARCH_LABELS[project.status] ?? project.status;
    const metaParts = [project.channel?.trim(), statusLabel].filter(Boolean);
    return buildCandidate(
      {
        key: `project:${project.id}`,
        id: project.id,
        group: "projects",
        title,
        meta: metaParts.join(" · "),
        to: `/?highlight=${encodeURIComponent(project.id)}`,
      },
      [
        project.channel ?? "",
        project.original_filename ?? "",
        project.content_type ?? "",
        statusLabel,
      ],
    );
  });

  const clips: IndexedCandidate[] = corpus.clips.map((clip) => {
    const title =
      clip.hook_text?.trim() ||
      (Array.isArray(clip.hook_options) ? clip.hook_options.find(Boolean)?.trim() : "") ||
      "Klip tanpa judul";
    const statusMeta = resolveClipTarget(clip);
    const projectTitle = clip.project_title?.trim() || "Tanpa nama project";
    const hookOpts = Array.isArray(clip.hook_options) ? clip.hook_options : [];
    return buildCandidate(
      {
        key: `clip:${clip.id}`,
        id: clip.id,
        group: "clips",
        title,
        meta: `${projectTitle} · ${statusMeta.label}`,
        to: `${statusMeta.route}?highlight=${encodeURIComponent(clip.id)}`,
      },
      [...hookOpts, projectTitle, statusMeta.label],
    );
  });

  const pages: IndexedCandidate[] = corpus.routes.map((route) =>
    buildCandidate(
      {
        key: `page:${route.to}`,
        id: route.to,
        group: "pages",
        title: route.label,
        meta: route.to,
        to: route.to,
      },
      [route.to, route.keywords ?? ""],
    ),
  );

  return { projects, clips, pages };
}

function queryCandidates(
  candidates: IndexedCandidate[],
  tokens: string[],
  rawNorm: string,
): SearchHit[] {
  const hits: SearchHit[] = [];
  for (const candidate of candidates) {
    const score = scorePreNormalized(tokens, rawNorm, candidate.primaryNorm, candidate.combinedNorm);
    if (score === null) continue;
    hits.push({
      key: candidate.key,
      id: candidate.id,
      group: candidate.group,
      title: candidate.title,
      meta: candidate.meta,
      to: candidate.to,
      score,
      titleRanges: [],
    });
  }
  const sorted = hits
    // an empty query keeps the corpus order (newest first) instead of A-Z (Minor)
    .sort((a, b) => b.score - a.score || (tokens.length > 0 ? a.title.localeCompare(b.title) : 0))
    .slice(0, MAX_SEARCH_GROUP_RESULTS);

  if (tokens.length > 0) {
    for (const hit of sorted) {
      hit.titleRanges = highlightRanges(hit.title, tokens);
    }
  }
  return sorted;
}

/** Searches a pre-built index with optional `klip:` / `project:` prefix filtering and title highlight ranges. */
export function searchIndex(index: SearchIndex, rawQuery: string): SearchGroups {
  const { scope, text } = parseSearchQuery(rawQuery);
  const rawNorm = normalizeSearchText(text);
  const tokens = rawNorm ? rawNorm.split(/\s+/).filter(Boolean) : [];

  return {
    projects:
      scope === "all" || scope === "projects"
        ? queryCandidates(index.projects, tokens, rawNorm)
        : [],
    clips:
      scope === "all" || scope === "clips"
        ? queryCandidates(index.clips, tokens, rawNorm)
        : [],
    pages: scope === "all" ? queryCandidates(index.pages, tokens, rawNorm) : [],
  };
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
  return searchIndex(buildSearchIndex(corpus), query);
}
