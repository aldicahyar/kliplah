import type { ClipCrossItem, PlatformName } from "../api/clips";

export interface PlatformColophonProps {
  uploads: ClipCrossItem["platform_uploads"];
  disabled?: boolean;
  onToggle: (platform: PlatformName, uploaded: boolean) => void;
}

const PLATFORMS: ReadonlyArray<{
  key: PlatformName;
  code: string;
  label: string;
}> = [
  { key: "tiktok", code: "TT", label: "TikTok" },
  { key: "reels", code: "IG", label: "Instagram Reels" },
  { key: "shorts", code: "YT", label: "YouTube Shorts" },
];

function formatUploadDate(isoDate: string | null | undefined): string | null {
  if (!isoDate) return null;
  const parsed = new Date(isoDate);
  if (Number.isNaN(parsed.getTime())) return null;
  try {
    return new Intl.DateTimeFormat("id-ID", {
      day: "2-digit",
      month: "short",
    }).format(parsed);
  } catch {
    return null;
  }
}

/** Compact editorial colophon controls for TT / IG / YT upload status (1-click toggle, never renders). */
export function PlatformColophon({
  uploads,
  disabled = false,
  onToggle,
}: PlatformColophonProps) {
  return (
    <div className="platform-colophon" role="group" aria-label="Kolofon status unggah platform">
      {PLATFORMS.map(({ key, code, label }) => {
        const state = uploads?.[key];
        const uploaded = Boolean(state?.uploaded);
        const dateLabel = uploaded ? formatUploadDate(state?.uploaded_at) : null;
        const ariaLabel = uploaded
          ? `Tandai belum diunggah ke ${label}`
          : `Tandai sudah diunggah ke ${label}`;

        return (
          <button
            key={key}
            type="button"
            className={`colophon-btn${uploaded ? " is-uploaded" : ""}`}
            aria-pressed={uploaded}
            aria-label={ariaLabel}
            disabled={disabled}
            onClick={(e) => {
              e.stopPropagation();
              onToggle(key, !uploaded);
            }}
          >
            <span className="colophon-mark" aria-hidden="true">
              {uploaded ? "■" : "□"}
            </span>
            <span className="caps">{code}</span>
            {dateLabel ? <span className="tabular colophon-date">{dateLabel}</span> : null}
          </button>
        );
      })}
    </div>
  );
}
