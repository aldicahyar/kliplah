import { useEffect, useId, useState } from "react";
import type { PlatformName } from "../api/clips";
import { formatHashtags, parseHashtags } from "../lib/hashtags";

export type CaptionField = "title" | "caption" | "hashtags";

export interface CaptionEditorProps {
  captions: Record<string, unknown>;
  editedFields: string[];
  open: boolean;
  onToggle: () => void;
  onSave: (platform: PlatformName, field: CaptionField, value: string | string[]) => void;
  error?: string | null;
  /** Source line added after the caption on copy and download; shown here, never edited or saved. */
  credit?: string;
}

const PLATFORMS: Array<{ key: PlatformName; label: string }> = [
  { key: "tiktok", label: "TIKTOK" },
  { key: "reels", label: "REELS" },
  { key: "shorts", label: "SHORTS" },
];

const PLACEHOLDER = "Kosongkan untuk diisi AI saat buat ulang";

function readPlatformValues(captions: Record<string, unknown>, platform: PlatformName) {
  const raw = captions[platform];
  const rec = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const title = typeof rec.title === "string" ? rec.title : "";
  const caption = typeof rec.caption === "string" ? rec.caption : "";
  const hashtags = Array.isArray(rec.hashtags)
    ? rec.hashtags.filter((t): t is string => typeof t === "string")
    : [];
  return { title, caption, hashtags };
}

function sameStringArray(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

export function CaptionEditor({
  captions,
  editedFields,
  open,
  onToggle,
  onSave,
  error = null,
  credit = "",
}: CaptionEditorProps) {
  const [platform, setPlatform] = useState<PlatformName>("tiktok");
  const current = readPlatformValues(captions, platform);

  const [titleDraft, setTitleDraft] = useState(current.title);
  const [captionDraft, setCaptionDraft] = useState(current.caption);
  const [hashtagsDraft, setHashtagsDraft] = useState(formatHashtags(current.hashtags));

  const titleId = useId();
  const captionId = useId();
  const hashtagsId = useId();

  useEffect(() => {
    const next = readPlatformValues(captions, platform);
    setTitleDraft(next.title);
    setCaptionDraft(next.caption);
    setHashtagsDraft(formatHashtags(next.hashtags));
  }, [captions, platform]);

  const isFieldEdited = (field: CaptionField) =>
    editedFields.includes(`captions.${platform}.${field}`);

  return (
    <div
      className="caption-editor"
      role="group"
      aria-label="Caption per platform"
      onClick={(e) => e.stopPropagation()}
    >
      <div className="caption-editor-summary">
        <span className="caps hook-picker-label">CAPTION</span>
        <span className="caps caption-editor-platforms-label">TIKTOK · REELS · SHORTS</span>
        <button type="button" className="link-act is-sub caption-editor-toggle" onClick={onToggle}>
          {open ? "Tutup" : "Buka"}
        </button>
      </div>

      {open ? (
        <div className="caption-editor-body">
          <div className="caption-platform-tabs" role="group" aria-label="Pilih platform">
            {PLATFORMS.map((p) => (
              <button
                key={p.key}
                type="button"
                className={`caption-platform-btn${platform === p.key ? " is-active" : ""}`}
                aria-pressed={platform === p.key}
                onClick={() => setPlatform(p.key)}
              >
                {p.label}
              </button>
            ))}
          </div>

          <div className="caption-field">
            <div className="caption-field-head">
              <label htmlFor={titleId} className="caption-field-label">
                Judul
              </label>
              <span className="tabular key-footnote">
                {titleDraft.length}/80
                {titleDraft.length > 80 ? " (melebihi batas 80 karakter)" : ""}
              </span>
              {isFieldEdited("title") ? (
                <span className="key-footnote hook-edited-tag">(diubah tangan)</span>
              ) : null}
            </div>
            <input
              id={titleId}
              type="text"
              className="caption-editor-input"
              placeholder={PLACEHOLDER}
              value={titleDraft}
              onChange={(e) => setTitleDraft(e.target.value)}
              onBlur={() => {
                if (titleDraft !== current.title) {
                  onSave(platform, "title", titleDraft);
                }
              }}
            />
          </div>

          <div className="caption-field">
            <div className="caption-field-head">
              <label htmlFor={captionId} className="caption-field-label">
                Caption
              </label>
              {isFieldEdited("caption") ? (
                <span className="key-footnote hook-edited-tag">(diubah tangan)</span>
              ) : null}
            </div>
            <textarea
              id={captionId}
              rows={2}
              className="caption-editor-input caption-editor-textarea"
              placeholder={PLACEHOLDER}
              value={captionDraft}
              onChange={(e) => setCaptionDraft(e.target.value)}
              onBlur={() => {
                if (captionDraft !== current.caption) {
                  onSave(platform, "caption", captionDraft);
                }
              }}
            />
            {credit ? <p className="key-footnote">{`Ditambahkan otomatis: ${credit}`}</p> : null}
          </div>

          <div className="caption-field">
            <div className="caption-field-head">
              <label htmlFor={hashtagsId} className="caption-field-label">
                Hashtag
              </label>
              {isFieldEdited("hashtags") ? (
                <span className="key-footnote hook-edited-tag">(diubah tangan)</span>
              ) : null}
            </div>
            <input
              id={hashtagsId}
              type="text"
              className="caption-editor-input"
              placeholder={PLACEHOLDER}
              value={hashtagsDraft}
              onChange={(e) => setHashtagsDraft(e.target.value)}
              onBlur={() => {
                const parsed = parseHashtags(hashtagsDraft);
                if (!sameStringArray(parsed, current.hashtags)) {
                  onSave(platform, "hashtags", parsed);
                }
              }}
            />
          </div>

          {error ? (
            <p className="clip-hook-error" role="alert">
              {error}
            </p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
