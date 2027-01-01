import { useEffect, useState } from "react";

/** Height divided by width of the picture at `url`, or null until it is known. */
export function useImageRatio(url: string | null): number | null {
  const [loaded, setLoaded] = useState<{ url: string; ratio: number } | null>(null);

  useEffect(() => {
    if (!url) return undefined;
    const image = new Image();
    image.onload = () => {
      if (image.naturalWidth > 0) setLoaded({ url, ratio: image.naturalHeight / image.naturalWidth });
    };
    image.src = url;
    return () => {
      image.onload = null;
    };
  }, [url]);

  return loaded !== null && loaded.url === url ? loaded.ratio : null;
}
