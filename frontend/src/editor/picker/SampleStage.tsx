import { useMemo, type ReactNode } from "react";
import { useFonts } from "../../api/system";
import { previewStyleFromEffective, type EffectivePreviewStyle } from "../../lib/clipPreview";

/** Miniature 9:16 stage; see `.anim-sample-stage` for why its children are sized in cqh. */
export function SampleStage({ heightPx, children }: { heightPx: number; children: ReactNode }) {
  return (
    <div className="anim-sample-stage" style={{ height: `${heightPx.toFixed(2)}px` }}>
      {children}
    </div>
  );
}

export function useSamplePreview(docStyle: Record<string, unknown>): EffectivePreviewStyle {
  const { data: fonts } = useFonts();
  return useMemo(() => previewStyleFromEffective(docStyle, fonts), [docStyle, fonts]);
}
