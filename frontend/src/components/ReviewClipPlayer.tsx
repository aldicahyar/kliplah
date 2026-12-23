import { useMemo } from "react";
import { useClip } from "../api/clips";
import { useFonts } from "../api/system";
import { parseOverlays } from "../lib/overlayEdit";
import { ClipSourcePlayer, type ClipSourcePlayerProps } from "./ClipSourcePlayer";

export interface ReviewClipPlayerProps
  extends Omit<ClipSourcePlayerProps, "effectiveStyle" | "fontUrl" | "overlays"> {
  /** Raw overlays of the clip as the API returns them. */
  overlays: unknown[];
}

/**
 * `/tinjau` player drawn in the clip's real style. Clip lists only carry the override, so the merged style comes
 * from the clip itself; until it arrives (or when it fails) the player keeps its simple text look.
 */
export function ReviewClipPlayer({ overlays, ...player }: ReviewClipPlayerProps) {
  const clipQuery = useClip(player.clipId);
  const fontsQuery = useFonts();
  const effectiveStyle = clipQuery.data?.effective_style;
  const fontUrl = fontsQuery.data?.find((font) => font.family === effectiveStyle?.font_family)?.file_url;
  const parsedOverlays = useMemo(() => parseOverlays(overlays), [overlays]);

  return (
    <>
      <ClipSourcePlayer
        {...player}
        effectiveStyle={effectiveStyle}
        fontUrl={fontUrl}
        overlays={parsedOverlays}
      />
      {clipQuery.isError ? (
        <p className="key-footnote" role="status">
          Gaya klip tidak bisa dimuat, jadi teks ditampilkan dengan tampilan sederhana. Tutup lalu buka lagi pratinjau
          untuk mencoba ulang.
        </p>
      ) : null}
    </>
  );
}
