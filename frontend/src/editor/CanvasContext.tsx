import { createContext, useContext, type ReactNode } from "react";
import { DEFAULT_CANVAS, type OutputCanvas } from "./canvas";

const CanvasContext = createContext<OutputCanvas>(DEFAULT_CANVAS);

export function CanvasProvider({
  value,
  children,
}: {
  value: OutputCanvas;
  children: ReactNode;
}) {
  return <CanvasContext.Provider value={value}>{children}</CanvasContext.Provider>;
}

export function useOutputCanvas(): OutputCanvas {
  return useContext(CanvasContext);
}
