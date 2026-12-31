import type { PlannedSound } from "./audioPlan";

export type SoundState = "loading" | "ready" | "error" | "missing";

export const START_GRACE_S = 0.1;
const LEVEL_RAMP_S = 0.015;

export interface EngineLevels {
  master: number;
  music: number;
  sfx: number;
  items: Record<string, number>;
}

export interface StartOptions {
  fromPlayingEvent?: boolean;
  rebuild?: boolean;
}

export interface AudioEngine {
  load(sounds: { key: string; url: string }[]): void;
  start(plan: PlannedSound[], fromT: number, opts?: StartOptions): Promise<void>;
  stop(): void;
  expectedTime(): number | null;
  setLevels(levels: EngineLevels): void;
  bufferOf(key: string): AudioBuffer | null;
  clearErrors(): void;
  resumeIfCreated(): void;
  dispose(): void;
}

interface EngineDeps {
  createContext: () => AudioContext;
  fetchData: (url: string) => Promise<ArrayBuffer>;
  onState: (key: string, state: SoundState) => void;
}

interface ActiveNode {
  key: string;
  soundKey: string;
  bus: "music" | "sfx";
  source: AudioBufferSourceNode;
  fadeIn: GainNode;
  fadeOut: GainNode;
  autoLevel: GainNode;
  itemGain: GainNode;
}

interface CachedSound {
  url: string;
  state: SoundState;
  buffer: AudioBuffer | null;
}

function setParamSmooth(param: AudioParam, value: number, now: number): void {
  if (typeof param.setTargetAtTime === "function") {
    param.setTargetAtTime(value, now, LEVEL_RAMP_S);
  } else {
    param.value = value;
  }
}

function applyFadeRamp(node: GainNode, ramp: [number, number][], startTime: number): void {
  if (ramp.length === 0) return;
  const [[t0, v0], ...rest] = ramp;
  if (typeof node.gain.setValueAtTime === "function") {
    node.gain.setValueAtTime(v0, startTime + t0);
  } else {
    node.gain.value = v0;
  }
  for (const [ti, vi] of rest) {
    if (typeof node.gain.linearRampToValueAtTime === "function") {
      node.gain.linearRampToValueAtTime(vi, startTime + ti);
    }
  }
}

function isNotFoundError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const status = (err as { status?: unknown }).status;
  return status === 404;
}

function disconnectNode(node: AudioNode): void {
  try {
    node.disconnect();
  } catch {
    // Best-effort cleanup during stop/dispose.
  }
}

function stopActiveNode(active: ActiveNode): void {
  try {
    active.source.stop();
  } catch {
    // Source may have already finished naturally or never started.
  }
  disconnectNode(active.source);
  disconnectNode(active.fadeIn);
  disconnectNode(active.fadeOut);
  disconnectNode(active.autoLevel);
  disconnectNode(active.itemGain);
}

/**
 * Web Audio mixer engine for editor music and SFX.
 * `<video>` is NEVER routed through this engine; it remains the external clock.
 */
export function createAudioEngine(deps: EngineDeps): AudioEngine {
  let ctx: AudioContext | null = null;
  let masterGain: GainNode | null = null;
  let musicGain: GainNode | null = null;
  let sfxGainNode: GainNode | null = null;
  let disposed = false;
  let runToken = 0;

  let baseFromT: number | null = null;
  let baseCtxTime: number | null = null;
  let levels: EngineLevels = { master: 1, music: 0.2, sfx: 0.8, items: {} };

  const cache = new Map<string, CachedSound>();
  const active = new Map<string, ActiveNode>();

  const ensureContext = (): AudioContext | null => {
    if (disposed) return null;
    if (ctx) return ctx;
    const created = deps.createContext();
    ctx = created;
    masterGain = created.createGain();
    musicGain = created.createGain();
    sfxGainNode = created.createGain();
    musicGain.connect(masterGain);
    sfxGainNode.connect(masterGain);
    masterGain.connect(created.destination);
    masterGain.gain.value = levels.master;
    musicGain.gain.value = levels.music;
    sfxGainNode.gain.value = levels.sfx;
    return created;
  };

  const stopAllNodes = (keepKeys?: ReadonlySet<string>): void => {
    for (const [key, node] of active) {
      if (keepKeys?.has(key)) continue;
      stopActiveNode(node);
      active.delete(key);
    }
  };

  const loadOne = (key: string, url: string): void => {
    const audioCtx = ensureContext();
    if (!audioCtx) return;
    const entry: CachedSound = { url, state: "loading", buffer: null };
    cache.set(key, entry);
    deps.onState(key, "loading");

    void deps
      .fetchData(url)
      .then((raw) => audioCtx.decodeAudioData(raw))
      .then((decoded) => {
        if (disposed || cache.get(key) !== entry) return;
        entry.buffer = decoded;
        entry.state = "ready";
        deps.onState(key, "ready");
      })
      .catch((err: unknown) => {
        if (disposed || cache.get(key) !== entry) return;
        entry.state = isNotFoundError(err) ? "missing" : "error";
        deps.onState(key, entry.state);
      });
  };

  const load = (sounds: { key: string; url: string }[]): void => {
    if (disposed) return;
    const wanted = new Set(sounds.map((s) => s.key));
    for (const key of Array.from(cache.keys())) {
      if (!wanted.has(key)) {
        cache.delete(key);
      }
    }
    if (sounds.length === 0) return;
    ensureContext();
    for (const { key, url } of sounds) {
      const existing = cache.get(key);
      if (existing && existing.url === url && (existing.state === "loading" || existing.state === "ready" || existing.state === "error" || existing.state === "missing")) {
        continue;
      }
      loadOne(key, url);
    }
  };

  const clearErrors = (): void => {
    for (const [key, entry] of cache) {
      if (entry.state === "error" || entry.state === "missing") {
        cache.delete(key);
      }
    }
  };

  const resumeIfCreated = (): void => {
    if (disposed || !ctx) return;
    if (ctx.state === "suspended") {
      void ctx.resume?.().catch(() => {
        // Browsers may still reject until a valid user activation.
      });
    }
  };

  const scheduleSound = (
    audioCtx: AudioContext,
    item: PlannedSound,
    now: number,
    opts?: StartOptions,
  ): void => {
    const entry = cache.get(item.soundKey);
    const buffer = entry?.buffer;
    if (!buffer || !musicGain || !sfxGainNode) return;

    const latency = typeof audioCtx.outputLatency === "number" ? audioCtx.outputLatency : 0;
    let when = now + item.delay - latency;
    let offset = item.bufferOffset;
    let dur = item.length;

    if (when < now) {
      const late = now - when;
      when = now;
      if (item.bus === "sfx" && opts?.fromPlayingEvent && offset + late <= START_GRACE_S) {
        offset = 0;
        dur = Math.min(buffer.duration, item.bufferOffset + item.length);
      } else {
        offset += late;
        dur -= late;
      }
    } else if (item.bus === "sfx" && opts?.fromPlayingEvent && item.delay === 0 && offset > 0 && offset <= START_GRACE_S) {
      when = now;
      offset = 0;
      dur = Math.min(buffer.duration, item.bufferOffset + item.length);
    }

    if (dur <= 0.001) return;

    const source = audioCtx.createBufferSource();
    source.buffer = buffer;
    if (item.loopFrom !== null) {
      source.loop = true;
      source.loopStart = item.loopFrom;
      source.loopEnd = buffer.duration;
    }

    const fadeIn = audioCtx.createGain();
    const fadeOut = audioCtx.createGain();
    const autoLevel = audioCtx.createGain();
    const itemGain = audioCtx.createGain();
    itemGain.gain.value = levels.items[item.key] ?? 1;

    applyFadeRamp(fadeIn, item.fadeIn, now);
    applyFadeRamp(fadeOut, item.fadeOut, now);
    applyFadeRamp(autoLevel, item.autoLevel, now);

    source.connect(fadeIn);
    fadeIn.connect(fadeOut);
    fadeOut.connect(autoLevel);
    autoLevel.connect(itemGain);
    itemGain.connect(item.bus === "music" ? musicGain : sfxGainNode);

    const record: ActiveNode = {
      key: item.key,
      soundKey: item.soundKey,
      bus: item.bus,
      source,
      fadeIn,
      fadeOut,
      autoLevel,
      itemGain,
    };
    active.set(item.key, record);
    source.addEventListener?.("ended", () => {
      if (active.get(item.key) === record) {
        active.delete(item.key);
        disconnectNode(source);
        disconnectNode(fadeIn);
        disconnectNode(fadeOut);
        disconnectNode(autoLevel);
        disconnectNode(itemGain);
      }
    });

    const clampedOffset = Math.max(0, Math.min(buffer.duration, offset));
    if (item.loopFrom !== null) {
      source.start(when, clampedOffset, dur);
    } else {
      const clampedDur = Math.max(0, Math.min(buffer.duration - clampedOffset, dur));
      if (clampedDur <= 0.001) {
        stopActiveNode(record);
        active.delete(item.key);
        return;
      }
      source.start(when, clampedOffset, clampedDur);
    }
  };

  const start = async (plan: PlannedSound[], fromT: number, opts?: StartOptions): Promise<void> => {
    if (disposed) return;
    if (plan.length === 0) {
      stop();
      return;
    }
    const audioCtx = ensureContext();
    if (!audioCtx) return;

    const myToken = ++runToken;
    const keepKeys = new Set<string>();
    if (opts?.rebuild) {
      for (const item of plan) {
        const running = active.get(item.key);
        if (running && item.bus === "sfx" && item.bufferOffset > 0 && running.soundKey === item.soundKey) {
          keepKeys.add(item.key);
        }
      }
    }
    stopAllNodes(keepKeys);

    if (audioCtx.state !== "running") {
      try {
        await audioCtx.resume();
      } catch {
        // Context blocked by autoplay policy; bail out silently.
        return;
      }
    }
    if (disposed || myToken !== runToken) return;

    const now = audioCtx.currentTime;
    baseFromT = fromT;
    baseCtxTime = now;
    for (const item of plan) {
      if (keepKeys.has(item.key)) continue;
      scheduleSound(audioCtx, item, now, opts);
    }
  };

  const stop = (): void => {
    runToken += 1;
    baseFromT = null;
    baseCtxTime = null;
    stopAllNodes();
  };

  const expectedTime = (): number | null => {
    if (!ctx || baseFromT === null || baseCtxTime === null) return null;
    return baseFromT + (ctx.currentTime - baseCtxTime);
  };

  const setLevels = (next: EngineLevels): void => {
    levels = next;
    if (!ctx || !masterGain || !musicGain || !sfxGainNode) return;
    const now = ctx.currentTime;
    setParamSmooth(masterGain.gain, next.master, now);
    setParamSmooth(musicGain.gain, next.music, now);
    setParamSmooth(sfxGainNode.gain, next.sfx, now);
    for (const node of active.values()) {
      if (node.bus === "sfx") {
        setParamSmooth(node.itemGain.gain, next.items[node.key] ?? 1, now);
      }
    }
  };

  const bufferOf = (key: string): AudioBuffer | null => cache.get(key)?.buffer ?? null;

  const dispose = (): void => {
    disposed = true;
    stop();
    cache.clear();
    if (ctx) {
      const toClose = ctx;
      ctx = null;
      masterGain = null;
      musicGain = null;
      sfxGainNode = null;
      void toClose.close?.().catch(() => {
        // Best-effort close on unmount.
      });
    }
  };

  return {
    load,
    start,
    stop,
    expectedTime,
    setLevels,
    bufferOf,
    clearErrors,
    resumeIfCreated,
    dispose,
  };
}
