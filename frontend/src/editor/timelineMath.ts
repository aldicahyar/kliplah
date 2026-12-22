export interface TimelineView {
  pxPerSec: number;
  scrollLeft: number;
  width: number;
}

export const MAX_PX_PER_SEC = 200;

export function fitPxPerSec(duration: number, width: number): number {
  const safeDur = Math.max(0.1, duration);
  const safeW = Math.max(100, width);
  return Math.min(MAX_PX_PER_SEC, safeW / safeDur);
}

export function clampZoom(pxPerSec: number, duration: number, width: number): number {
  const minZoom = fitPxPerSec(duration, width);
  return Math.max(minZoom, Math.min(MAX_PX_PER_SEC, pxPerSec));
}

export function secToPx(t: number, view: TimelineView): number {
  return t * view.pxPerSec - view.scrollLeft;
}

export function pxToSec(x: number, view: TimelineView): number {
  return (x + view.scrollLeft) / Math.max(1, view.pxPerSec);
}

export interface RulerTick {
  t: number;
  label: string;
  major: boolean;
}

function formatTickLabel(sec: number): string {
  const total = Math.max(0, Math.round(sec * 10) / 10);
  const mm = Math.floor(total / 60);
  const ss = Math.floor(total % 60);
  const tenths = Math.round((total - Math.floor(total)) * 10);
  const base = `${mm}:${String(ss).padStart(2, "0")}`;
  return tenths > 0 ? `${base},${tenths}` : base;
}

const MAJOR_STEPS = [0.5, 1, 2, 5, 10, 15, 30, 60];

export function rulerTicks(view: TimelineView, duration: number): RulerTick[] {
  const safeDur = Math.max(0, duration);
  const pxPerSec = Math.max(1, view.pxPerSec);
  const minMajorPx = 72;
  const majorStep =
    MAJOR_STEPS.find((s) => s * pxPerSec >= minMajorPx) ??
    MAJOR_STEPS[MAJOR_STEPS.length - 1];
  const minorStep = majorStep >= 5 ? majorStep / 5 : majorStep / 2;

  const ticks: RulerTick[] = [];
  const count = Math.floor(safeDur / minorStep + 1e-6);
  for (let i = 0; i <= count; i += 1) {
    const t = Math.round(i * minorStep * 1000) / 1000;
    const isMajor = Math.abs((t / majorStep) - Math.round(t / majorStep)) < 1e-4;
    ticks.push({
      t,
      label: isMajor ? formatTickLabel(t) : "",
      major: isMajor,
    });
  }
  return ticks;
}

// WheelEvent.deltaMode values (DOM_DELTA_PIXEL / LINE / PAGE). Firefox reports mouse wheels in lines.
const WHEEL_DELTA_LINE = 1;
const WHEEL_DELTA_PAGE = 2;
export const WHEEL_LINE_PX = 16;

export function wheelDeltaPx(delta: number, deltaMode: number, pagePx: number): number {
  if (deltaMode === WHEEL_DELTA_LINE) return delta * WHEEL_LINE_PX;
  if (deltaMode === WHEEL_DELTA_PAGE) return delta * pagePx;
  return delta;
}
