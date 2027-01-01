import { vi } from "vitest";

/** jsdom has no 2D canvas: record what is drawn and cleared instead. */
export function mockCanvas2d() {
  const drawImage = vi.fn();
  const clearRect = vi.fn();
  const context = {
    fillStyle: "", filter: "", drawImage, clearRect, fillRect: vi.fn(), save: vi.fn(), restore: vi.fn(),
  };
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(
    context as unknown as CanvasRenderingContext2D,
  );
  return { drawImage, clearRect };
}

export interface FakeVideoState {
  readyState: number;
  seeking: boolean;
  videoWidth: number;
  videoHeight: number;
}

/** Give a jsdom video the properties of a loaded one; change the returned state to make it seek. */
export function loadFakeVideo(video: HTMLVideoElement, overrides: Partial<FakeVideoState> = {}): FakeVideoState {
  const state = { readyState: 4, seeking: false, videoWidth: 854, videoHeight: 480, ...overrides };
  Object.defineProperties(video, {
    readyState: { configurable: true, get: () => state.readyState },
    seeking: { configurable: true, get: () => state.seeking },
    videoWidth: { configurable: true, get: () => state.videoWidth },
    videoHeight: { configurable: true, get: () => state.videoHeight },
  });
  return state;
}
