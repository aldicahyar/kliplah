import type { CSSProperties, ReactNode } from "react";
import type { OutputCanvas } from "../canvas";

export interface PictureAreaProps {
  top: number;
  canvas: OutputCanvas;
  children: ReactNode;
}

/** Overflow-clipping frame for video, blur backdrop, split layer, and image effects below a title panel. */
export function PictureArea({ top, canvas, children }: PictureAreaProps) {
  const style: CSSProperties = {
    position: "absolute",
    left: 0,
    right: 0,
    top: top > 0 ? `${(top / canvas.height) * 100}%` : 0,
    bottom: 0,
    overflow: "hidden",
    zIndex: 0,
    pointerEvents: "none",
  };
  return (
    <div data-testid="picture-area" style={style}>
      {children}
    </div>
  );
}
