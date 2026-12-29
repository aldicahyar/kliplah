import table from "../../../shared/text_animations.json";

export type AnimKind = "word" | "active" | "in" | "out";

export interface AnimState {
  scale: number;
  dx: number;
  dy: number;
  rotate: number;
  opacity: number;
  blur: number;
  chars: number | null;
  sweep: number | null;
}

export const WORD_TYPES = table.lists.word as readonly string[];
export const ACTIVE_TYPES = table.lists.active as readonly string[];
export const IN_TYPES = table.lists.in as readonly string[];
export const OUT_TYPES = table.lists.out as readonly string[];

interface Keyframe {
  at: number;
  scale?: number;
  dx?: number;
  dy?: number;
  rotate?: number;
  opacity?: number;
  blur?: number;
}

interface AnimSpec {
  duration: number;
  easing: string;
  per_char?: number;
  max?: number;
  special?: string;
  keyframes?: Keyframe[];
}

const DEFAULTS: Record<"scale" | "dx" | "dy" | "rotate" | "opacity" | "blur", number> = {
  scale: 1.0,
  dx: 0.0,
  dy: 0.0,
  rotate: 0.0,
  opacity: 1.0,
  blur: 0.0,
};

function normalState(extra?: Partial<AnimState>): AnimState {
  return {
    ...DEFAULTS,
    chars: null,
    sweep: null,
    ...extra,
  };
}

export function ease(name: string, u: number): number {
  const clamped = Math.max(0, Math.min(1, u));
  if (name === "easeOutCubic") {
    return 1 - Math.pow(1 - clamped, 3);
  }
  if (name === "easeInCubic") {
    return Math.pow(clamped, 3);
  }
  if (name === "easeInOutSine") {
    return 0.5 - Math.cos(Math.PI * clamped) / 2;
  }
  if (name === "bounce") {
    return 1 - Math.pow(1 - clamped, 2);
  }
  return clamped;
}

function getSpec(kind: AnimKind, type: string): AnimSpec | undefined {
  const group = table[kind] as Record<string, AnimSpec>;
  return group[type];
}

/** Characters the typewriter counts, as Python's `len` does in the render: an emoji is one. Line breaks are not typed. */
export function typedCharCount(text: string): number {
  return Array.from(text.replace(/\n/g, "")).length;
}

/** `text` cut after its first `count` characters, never through the middle of one. */
export function splitTyped(text: string, count: number): [shown: string, hidden: string] {
  const chars = Array.from(text);
  return [chars.slice(0, count).join(""), chars.slice(count).join("")];
}

export function duration(
  kind: AnimKind,
  type: string,
  opts?: { chars?: number; gap?: number },
): number {
  if (type === "none") return 0;
  const spec = getSpec(kind, type);
  if (!spec) return 0;
  const chars = Math.max(0, opts?.chars ?? 0);
  const gap = opts?.gap;
  if (spec.special === "typewriter") {
    let d = chars * (spec.per_char ?? 0);
    if (spec.max !== undefined) d = Math.min(d, spec.max);
    if (gap !== undefined) d = Math.min(d, Math.max(0, gap));
    return d;
  }
  if (spec.special === "sweep") {
    return gap !== undefined ? Math.max(0, gap) : spec.duration;
  }
  let d = spec.duration;
  if (kind === "active" && gap !== undefined) {
    d = Math.min(d, Math.max(0, gap));
  }
  return d;
}

export function stateAt(
  kind: AnimKind,
  type: string,
  t: number,
  opts?: { chars?: number; gap?: number },
): AnimState {
  if (type === "none") return normalState();
  const spec = getSpec(kind, type);
  if (!spec) return normalState();
  const chars = Math.max(0, opts?.chars ?? 0);
  const d = duration(kind, type, opts);

  if (spec.special === "typewriter") {
    let visible: number;
    if (t < 0) visible = 0;
    else if (d <= 0 || t >= d) visible = chars;
    else visible = Math.floor((t / d) * chars);
    return normalState({ chars: visible });
  }

  if (spec.special === "sweep") {
    let s: number;
    if (t < 0) s = 0;
    else if (d <= 0 || t >= d) s = 1;
    else s = t / d;
    return normalState({ sweep: s });
  }

  if (spec.special === "dim") {
    return normalState({ opacity: 1 });
  }

  let u: number;
  if (d <= 0 || t >= d) {
    if (kind === "out") u = 1;
    else return normalState();
  } else if (t < 0) {
    u = 0;
  } else {
    u = t / d;
  }

  const kfs = spec.keyframes ?? [];
  const out = { ...DEFAULTS };
  for (const prop of Object.keys(DEFAULTS) as (keyof typeof DEFAULTS)[]) {
    const pts: [number, number][] = [];
    for (const kf of kfs) {
      const v = kf[prop];
      if (v !== undefined) pts.push([kf.at, v]);
    }
    if (pts.length === 0) continue;
    if (u <= pts[0][0]) {
      out[prop] = pts[0][1];
    } else if (u >= pts[pts.length - 1][0]) {
      out[prop] = pts[pts.length - 1][1];
    } else {
      for (let i = 0; i < pts.length - 1; i++) {
        const [a0, v0] = pts[i];
        const [a1, v1] = pts[i + 1];
        if (u >= a0 && u <= a1) {
          const segU = a1 > a0 ? (u - a0) / (a1 - a0) : 1;
          out[prop] = v0 + (v1 - v0) * ease(spec.easing, segU);
          break;
        }
      }
    }
  }
  return normalState(out);
}

export function fitInOut(
  shown: number,
  inType: string,
  outType: string,
  inChars = 0,
): [number, number] {
  const dIn = duration("in", inType, { chars: inChars });
  const dOut = duration("out", outType);
  const total = dIn + dOut;
  if (total <= 0 || total <= shown) {
    return [dIn, dOut];
  }
  const ratio = Math.max(0, shown) / total;
  return [dIn * ratio, dOut * ratio];
}
