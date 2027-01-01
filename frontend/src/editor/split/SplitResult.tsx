import { useEffect, useRef } from "react";
import type { SourceSize } from "../../lib/framing";
import type { SplitPerson } from "../../lib/peopleSplit";
import type { OutputCanvas } from "../canvas";
import { drawPeopleSplit } from "../stage/peopleSplitDraw";

export interface SplitResultProps {
  image: HTMLImageElement | null;
  people: SplitPerson[];
  src: SourceSize;
  outputCanvas: OutputCanvas;
}

const RESULT_MAX_SIDE = 640;

/** What the chosen people look like on screen, from the picture they were picked on. */
export function SplitResult({ image, people, src, outputCanvas }: SplitResultProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const scale = RESULT_MAX_SIDE / Math.max(outputCanvas.width, outputCanvas.height);
  const width = Math.round(outputCanvas.width * scale);
  const height = Math.round(outputCanvas.height * scale);

  useEffect(() => {
    const ctx = canvasRef.current?.getContext("2d");
    if (!ctx) return;
    ctx.clearRect(0, 0, width, height);
    if (!image) return;
    const picture = { source: image, width: image.naturalWidth, height: image.naturalHeight };
    drawPeopleSplit(ctx, picture, people, src, outputCanvas, { width, height });
  }, [image, people, src, outputCanvas, width, height]);

  return (
    <section className="split-result" aria-label="Hasil">
      <h3 className="caps">Hasil</h3>
      <canvas ref={canvasRef} width={width} height={height} aria-hidden="true" />
    </section>
  );
}
