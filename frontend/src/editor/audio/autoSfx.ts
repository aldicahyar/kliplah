import type { SubtitleLine } from "../../api/clips";
import { isNoSpaceLanguage, tokenizeSubtitle } from "../../lib/subtitleEdit";
import { AUDIO_MIX_TABLE, MAX_SFX, SFX_END_MARGIN_S, type SfxItem } from "./clipAudio";

export type Density = "jarang" | "sedang" | "ramai";

export interface PlanAutoSfxInput {
  lines: SubtitleLine[];
  hookText: string;
  hookEnabled: boolean;
  density: Density;
  manual: SfxItem[];
  duration: number;
  languageOf: (line: SubtitleLine) => string | null;
  available: (soundId: string) => boolean;
  newId: () => string;
}

export interface PlanAutoSfxResult {
  items: SfxItem[];
  candidates: number;
}

interface Candidate {
  priority: number;
  soundId: string;
  t: number;
}

const GAP_EPS_S = 1e-6;
const STOP_WORDS = new Set<string>(AUDIO_MIX_TABLE.auto.stop_words);
const MIN_WORD_LEN = AUDIO_MIX_TABLE.auto.min_word_len;
const SOUNDS = AUDIO_MIX_TABLE.auto.sounds;
const GAPS_S: Record<Density, number> = AUDIO_MIX_TABLE.auto.gaps_s;
const EDGE_PUNCT_RE = /^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu;
const DIGIT_RE = /\d/;

function normalizeWord(raw: string): string {
  return raw.toLowerCase().replace(EDGE_PUNCT_RE, "");
}

function r3(n: number): number {
  return Math.round(n * 1000) / 1000;
}

function extractHookWords(hookText: string): string[] {
  const words = hookText
    .split(/\s+/)
    .map(normalizeWord)
    .filter((w) => w.length >= MIN_WORD_LEN && !STOP_WORDS.has(w));
  return Array.from(new Set(words));
}

function collectCandidates(input: PlanAutoSfxInput): Candidate[] {
  const candidates: Candidate[] = [];
  if (input.hookEnabled && input.hookText.trim().length > 0) {
    candidates.push({ priority: 1, soundId: SOUNDS.hook, t: 0 });
  }

  const hookWords = extractHookWords(input.hookText);

  for (const line of input.lines) {
    const lang = input.languageOf(line);
    const noSpace = isNoSpaceLanguage(lang);
    const tokens = tokenizeSubtitle(line.text, lang);
    const words = line.words ?? [];
    const exactWords =
      words.length > 0 && words.length === tokens.length && !words.some((w) => w.approx);

    for (let i = 0; i < tokens.length; i += 1) {
      const token = tokens[i];
      const norm = normalizeWord(token);
      if (!norm) continue;
      const t = exactWords ? r3(words[i].start) : r3(line.start);
      if (DIGIT_RE.test(norm)) {
        candidates.push({ priority: 2, soundId: SOUNDS.number, t });
      } else if (!noSpace && hookWords.some((hw) => norm.startsWith(hw))) {
        candidates.push({ priority: 3, soundId: SOUNDS.hook_word, t });
      }
    }
  }

  return candidates;
}

/**
 * Deterministic automatic SFX planner matching spec §5.5 and shared/audio_mix.json.
 * Candidates are sorted by `(priority, time)` and placed respecting minimum spacing
 * against both newly accepted items and existing manual SFX.
 */
export function planAutoSfx(input: PlanAutoSfxInput): PlanAutoSfxResult {
  const allCandidates = collectCandidates(input);
  allCandidates.sort((a, b) => a.priority - b.priority || a.t - b.t);

  const gap = GAPS_S[input.density];
  const maxStart = Math.max(0, r3(input.duration - SFX_END_MARGIN_S));
  const occupied: number[] = input.manual.map((s) => s.start);
  const roomLeft = Math.max(0, MAX_SFX - input.manual.length);
  const accepted: SfxItem[] = [];

  for (const cand of allCandidates) {
    if (accepted.length >= roomLeft) break;
    if (!input.available(cand.soundId)) continue;
    if (cand.t < 0 || cand.t > maxStart + GAP_EPS_S) continue;
    if (occupied.some((t) => Math.abs(t - cand.t) < gap - GAP_EPS_S)) continue;
    occupied.push(cand.t);
    accepted.push({
      id: input.newId(),
      source: "builtin",
      sound_id: cand.soundId,
      start: r3(Math.min(maxStart, cand.t)),
      volume: AUDIO_MIX_TABLE.defaults.sfx_item_volume,
      auto: true,
    });
  }

  accepted.sort((a, b) => a.start - b.start || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return { items: accepted, candidates: allCandidates.length };
}
