import { canvasFor } from "../../canvas";
import type { SampleQueue } from "./useSampleQueue";

export interface SampleImageProps {
  url: string;
  aspect: string;
  samples: SampleQueue;
}

/** A small picture of a card in the shape of the clip; an empty place until its turn has come. */
export function SampleImage({ url, aspect, samples }: SampleImageProps) {
  const { width, height } = canvasFor(aspect);
  const shape = { aspectRatio: `${width} / ${height}` };
  return (
    <span className="bumper-preset-sample" style={shape}>
      {samples.isShown(url) ? (
        <img
          src={url}
          alt=""
          loading="lazy"
          draggable={false}
          style={shape}
          onLoad={() => samples.answer(url, "ok")}
          onError={() => samples.answer(url, "broken")}
        />
      ) : null}
    </span>
  );
}

export function SampleRetry({ samples }: Pick<SampleImageProps, "samples">) {
  if (!samples.anyBroken) return null;
  return (
    <button type="button" className="editor-btn" onClick={samples.askAgain}>
      Muat ulang contoh
    </button>
  );
}
