import type { ReactNode } from "react";
import type { PreviewShadowStyle } from "../../lib/clipPreview";
import { shadowFilter } from "./textOverlayStyle";

export interface TextShadowProps {
  shadow: PreviewShadowStyle | null;
  /** Lay the text out as a block (captions) instead of inline (hook). */
  block?: boolean;
  children: ReactNode;
}

/**
 * Hard shadow behind text and its outline, as libass draws it. It is a `drop-shadow` filter because extra
 * `text-shadow` layers would overlap each other and make a translucent shadow look nearly solid.
 */
export function TextShadow({ shadow, block = false, children }: TextShadowProps) {
  const filter = shadowFilter(shadow);
  if (!filter) return <>{children}</>;
  return (
    <span data-text-shadow="" style={{ display: block ? "block" : "inline-block", filter }}>
      {children}
    </span>
  );
}
