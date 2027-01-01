import { useEffect, useRef, type RefObject } from "react";
import type { SourceSize } from "../../lib/framing";
import type { SplitPerson } from "../../lib/peopleSplit";
import type { OutputCanvas } from "../canvas";
import { drawPeopleSplit } from "./peopleSplitDraw";

export interface PeopleSplitLayerProps {
  videoRef: RefObject<HTMLVideoElement | null>;
  /** Keep the same array while nobody changes: a new one means another picture. */
  people: SplitPerson[];
  sourceSize: SourceSize | null;
  outputCanvas: OutputCanvas;
  playing: boolean;
  /** Colour filter of the video, as a CSS filter. */
  filter: string | null;
}

const LAYER_SCALE = 0.5;

function hasFrame(video: HTMLVideoElement | null): video is HTMLVideoElement {
  return (
    video !== null &&
    !video.seeking &&
    video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA &&
    video.videoWidth > 0
  );
}

/** The people of a split part, cut from the one playing video so that they cannot run apart. */
export function PeopleSplitLayer({
  videoRef,
  people,
  sourceSize,
  outputCanvas,
  playing,
  filter,
}: PeopleSplitLayerProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const width = Math.round(outputCanvas.width * LAYER_SCALE);
  const height = Math.round(outputCanvas.height * LAYER_SCALE);

  /** Draw the current frame; false while the video has none to show. */
  const draw = (): boolean => {
    const video = videoRef.current;
    const ctx = canvasRef.current?.getContext("2d");
    if (!ctx || !sourceSize || !hasFrame(video)) return false;
    const picture = { source: video, width: video.videoWidth, height: video.videoHeight };
    drawPeopleSplit(ctx, picture, people, sourceSize, outputCanvas, { width, height });
    return true;
  };
  const drawRef = useRef(draw);
  drawRef.current = draw;

  useEffect(() => {
    // The old picture belongs to another part: show nothing until the video gets there.
    if (!drawRef.current()) canvasRef.current?.getContext("2d")?.clearRect(0, 0, width, height);
  }, [people, sourceSize, outputCanvas, width, height]);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return undefined;
    const onFrame = () => void drawRef.current();
    video.addEventListener("seeked", onFrame);
    video.addEventListener("loadeddata", onFrame);
    return () => {
      video.removeEventListener("seeked", onFrame);
      video.removeEventListener("loadeddata", onFrame);
    };
  }, [videoRef]);

  useEffect(() => {
    if (!playing) return undefined;
    let frame = 0;
    const tick = () => {
      drawRef.current();
      frame = window.requestAnimationFrame(tick);
    };
    frame = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(frame);
  }, [playing]);

  return (
    <canvas
      ref={canvasRef}
      data-testid="people-split-layer"
      className="people-split-layer"
      style={filter ? { filter } : undefined}
      width={width}
      height={height}
      aria-hidden="true"
    />
  );
}
