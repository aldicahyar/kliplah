import { describe, expect, it, vi } from "vitest";
import { createAudioEngine, START_GRACE_S, type SoundState } from "../editor/audio/audioEngine";
import type { PlannedSound } from "../editor/audio/audioPlan";

export interface RecordedSource {
  buffer: AudioBuffer | null;
  loop: boolean;
  loopStart: number;
  loopEnd: number;
  started: Array<{ when: number; offset: number; duration?: number }>;
  stopped: boolean;
}

export interface FakeGainNode {
  gain: {
    value: number;
    setValueAtTime: ReturnType<typeof vi.fn>;
    linearRampToValueAtTime: ReturnType<typeof vi.fn>;
    setTargetAtTime: ReturnType<typeof vi.fn>;
  };
  connect: ReturnType<typeof vi.fn>;
  disconnect: ReturnType<typeof vi.fn>;
}

export function createFakeAudioContext() {
  const sources: RecordedSource[] = [];
  const gains: FakeGainNode[] = [];
  let currentTime = 10;
  let resumeResolver: (() => void) | null = null;
  let autoResolveResume = true;
  let state: AudioContextState = "suspended";

  const makeGain = (): FakeGainNode => {
    const node: FakeGainNode = {
      gain: {
        value: 1,
        setValueAtTime: vi.fn((v: number) => {
          node.gain.value = v;
        }),
        linearRampToValueAtTime: vi.fn((v: number) => {
          node.gain.value = v;
        }),
        setTargetAtTime: vi.fn((v: number) => {
          node.gain.value = v;
        }),
      },
      connect: vi.fn(),
      disconnect: vi.fn(),
    };
    gains.push(node);
    return node;
  };

  const ctx = {
    get currentTime() {
      return currentTime;
    },
    set currentTime(v: number) {
      currentTime = v;
    },
    get state() {
      return state;
    },
    outputLatency: 0,
    destination: { id: "dest" },
    resume: vi.fn(() => {
      if (autoResolveResume) {
        state = "running";
        return Promise.resolve();
      }
      return new Promise<void>((resolve) => {
        resumeResolver = () => {
          state = "running";
          resolve();
        };
      });
    }),
    close: vi.fn(() => {
      state = "closed";
      return Promise.resolve();
    }),
    createGain: vi.fn(makeGain),
    createBufferSource: vi.fn(() => {
      const rec: RecordedSource = {
        buffer: null,
        loop: false,
        loopStart: 0,
        loopEnd: 0,
        started: [],
        stopped: false,
      };
      sources.push(rec);
      return {
        get buffer() {
          return rec.buffer;
        },
        set buffer(v: AudioBuffer | null) {
          rec.buffer = v;
        },
        get loop() {
          return rec.loop;
        },
        set loop(v: boolean) {
          rec.loop = v;
        },
        get loopStart() {
          return rec.loopStart;
        },
        set loopStart(v: number) {
          rec.loopStart = v;
        },
        get loopEnd() {
          return rec.loopEnd;
        },
        set loopEnd(v: number) {
          rec.loopEnd = v;
        },
        connect: vi.fn(),
        disconnect: vi.fn(),
        start: vi.fn((when = 0, offset = 0, duration?: number) => {
          rec.started.push({ when, offset, duration });
        }),
        stop: vi.fn(() => {
          rec.stopped = true;
        }),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      };
    }),
    decodeAudioData: vi.fn(async (buf: ArrayBuffer) => {
      const dur = Math.max(0.2, buf.byteLength / 100);
      return {
        duration: dur,
        sampleRate: 100,
        numberOfChannels: 2,
        length: Math.round(dur * 100),
        getChannelData: () => new Float32Array(Math.round(dur * 100)).fill(0.5),
      } as unknown as AudioBuffer;
    }),
  };

  return {
    ctx: ctx as unknown as AudioContext,
    raw: ctx,
    sources,
    gains,
    advance(sec: number) {
      currentTime += sec;
    },
    holdResume() {
      autoResolveResume = false;
    },
    releaseResume() {
      autoResolveResume = true;
      resumeResolver?.();
      resumeResolver = null;
    },
  };
}

async function flushMicrotasks(turns = 4) {
  for (let i = 0; i < turns; i += 1) {
    await Promise.resolve();
  }
}

describe("createAudioEngine", () => {
  it("loads each sound once and decodes before the first play", async () => {
    const fake = createFakeAudioContext();
    const states: Record<string, SoundState> = {};
    const fetchData = vi.fn(async () => new ArrayBuffer(200));
    const createContext = vi.fn(() => fake.ctx);
    const engine = createAudioEngine({
      createContext,
      fetchData,
      onState: (k, s) => {
        states[k] = s;
      },
    });

    engine.load([{ key: "builtin:pop", url: "/api/system/sfx/pop.flac" }]);
    engine.load([{ key: "builtin:pop", url: "/api/system/sfx/pop.flac" }]);
    await flushMicrotasks();

    expect(createContext).toHaveBeenCalledTimes(1);
    expect(fetchData).toHaveBeenCalledTimes(1);
    expect(fake.raw.resume).not.toHaveBeenCalled();
    expect(states["builtin:pop"]).toBe("ready");
    expect(engine.bufferOf("builtin:pop")?.duration).toBe(2);
    engine.dispose();
  });

  it("a late resume after pause plays nothing", async () => {
    const fake = createFakeAudioContext();
    fake.holdResume();
    const engine = createAudioEngine({
      createContext: () => fake.ctx,
      fetchData: async () => new ArrayBuffer(300),
      onState: () => {},
    });
    engine.load([{ key: "asset:m1", url: "/m1.flac" }]);
    await flushMicrotasks();

    const plan: PlannedSound[] = [
      { key: "music", soundKey: "asset:m1", bus: "music", delay: 0, bufferOffset: 0, length: 3, loopFrom: 0, fadeIn: [], fadeOut: [], autoLevel: [] },
    ];
    const startP = engine.start(plan, 0);
    engine.stop();
    fake.releaseResume();
    await startP;

    expect(fake.sources).toHaveLength(0);
    expect(engine.expectedTime()).toBeNull();
    engine.dispose();
  });

  it("plays a pop at the playhead in full within START_GRACE_S", async () => {
    expect(START_GRACE_S).toBe(0.1);
    const fake = createFakeAudioContext();
    const engine = createAudioEngine({
      createContext: () => fake.ctx,
      fetchData: async () => new ArrayBuffer(50), // 0.5 s
      onState: () => {},
    });
    engine.load([{ key: "builtin:pop", url: "/pop.flac" }]);
    await flushMicrotasks();

    const plan: PlannedSound[] = [
      { key: "s1", soundKey: "builtin:pop", bus: "sfx", delay: 0, bufferOffset: 0.05, length: 0.45, loopFrom: null, fadeIn: [], fadeOut: [], autoLevel: [] },
    ];
    await engine.start(plan, 2.05, { fromPlayingEvent: true });

    expect(fake.sources).toHaveLength(1);
    expect(fake.sources[0].started[0].offset).toBe(0);
    expect(fake.sources[0].started[0].duration).toBeCloseTo(0.5, 5);
    engine.dispose();
  });

  it("does not repeat a running sound when the plan is rebuilt", async () => {
    const fake = createFakeAudioContext();
    const engine = createAudioEngine({
      createContext: () => fake.ctx,
      fetchData: async () => new ArrayBuffer(100), // 1.0 s
      onState: () => {},
    });
    engine.load([{ key: "builtin:boom", url: "/boom.flac" }]);
    await flushMicrotasks();

    const plan1: PlannedSound[] = [
      { key: "s1", soundKey: "builtin:boom", bus: "sfx", delay: 0, bufferOffset: 0.1, length: 0.9, loopFrom: null, fadeIn: [], fadeOut: [], autoLevel: [] },
    ];
    await engine.start(plan1, 1.1);
    expect(fake.sources).toHaveLength(1);

    const plan2: PlannedSound[] = [
      { key: "s1", soundKey: "builtin:boom", bus: "sfx", delay: 0, bufferOffset: 0.3, length: 0.7, loopFrom: null, fadeIn: [], fadeOut: [], autoLevel: [] },
    ];
    await engine.start(plan2, 1.3, { rebuild: true });
    expect(fake.sources).toHaveLength(1);
    expect(fake.sources[0].stopped).toBe(false);
    engine.dispose();
  });

  it("plays the automatic level on its own gain and lets go of it on stop", async () => {
    const fake = createFakeAudioContext();
    const engine = createAudioEngine({
      createContext: () => fake.ctx,
      fetchData: async () => new ArrayBuffer(300),
      onState: () => {},
    });
    engine.load([{ key: "asset:m1", url: "/m1.flac" }]);
    await flushMicrotasks();
    const plan: PlannedSound[] = [
      { key: "music", soundKey: "asset:m1", bus: "music", delay: 0, bufferOffset: 0, length: 3, loopFrom: 0, fadeIn: [], fadeOut: [], autoLevel: [[0, 2.25], [1, 1]] },
    ];
    await engine.start(plan, 0);
    const node = fake.gains.find((g) => g.gain.linearRampToValueAtTime.mock.calls.length > 0);
    expect(node?.gain.setValueAtTime).toHaveBeenCalledWith(2.25, 10);
    expect(node?.gain.linearRampToValueAtTime).toHaveBeenCalledWith(1, 11);
    expect(node?.connect).toHaveBeenCalledTimes(1);
    engine.stop();
    expect(node?.disconnect).toHaveBeenCalled();
    engine.dispose();
  });

  it("resumes the context on resumeIfCreated when context exists", async () => {
    const fake = createFakeAudioContext();
    const engine = createAudioEngine({
      createContext: () => fake.ctx,
      fetchData: async () => new ArrayBuffer(100),
      onState: () => {},
    });
    engine.resumeIfCreated();
    expect(fake.raw.resume).not.toHaveBeenCalled();

    engine.load([{ key: "builtin:pop", url: "/pop.flac" }]);
    engine.resumeIfCreated();
    expect(fake.raw.resume).toHaveBeenCalledTimes(1);
    engine.dispose();
  });

  it("disposes on unmount and reports 404 as missing and other errors as error", async () => {
    const fake = createFakeAudioContext();
    const states: Record<string, SoundState> = {};
    const engine = createAudioEngine({
      createContext: () => fake.ctx,
      fetchData: async (url) => {
        if (url.includes("404")) {
          const err = new Error("Not found") as Error & { status?: number };
          err.status = 404;
          throw err;
        }
        throw new Error("boom");
      },
      onState: (k, s) => {
        states[k] = s;
      },
    });
    engine.load([
      { key: "asset:404", url: "/404.flac" },
      { key: "asset:err", url: "/err.flac" },
    ]);
    await flushMicrotasks();
    expect(states["asset:404"]).toBe("missing");
    expect(states["asset:err"]).toBe("error");
    engine.dispose();
    expect(fake.raw.close).toHaveBeenCalledTimes(1);
  });
});
