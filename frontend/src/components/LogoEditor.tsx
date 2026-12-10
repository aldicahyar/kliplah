import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ClipPatch, ClipWithStyleOut } from "../api/clips";
import { ApiError } from "../api/client";
import { uploadAsset } from "../api/system";
import { EditorialDropdown } from "./EditorialDropdown";
import { StatusNotice } from "./StatusNotice";
import type { EffectiveStyle } from "./StyleEditor";

export interface LogoValue {
  enabled: boolean;
  asset_id: string;
  anchor: "top-left" | "top-right" | "top-center" | "bottom-left" | "bottom-right";
  size: number;
  opacity: number;
}

export interface LogoEditorProps {
  clip: ClipWithStyleOut;
  locked: boolean;
  enqueue: (
    build: (latest: ClipWithStyleOut) => ClipPatch | null,
    opts?: { kind?: "trim" | "other" },
  ) => Promise<ClipWithStyleOut | null>;
  onDraftStyle?: (style: EffectiveStyle | null) => void;
  registerFlush?: (flush: (() => void) | null) => void;
}

export const LOGO_ANCHOR_OPTIONS = [
  { value: "top-left", label: "Kiri atas" },
  { value: "top-right", label: "Kanan atas" },
  { value: "top-center", label: "Tengah atas" },
  { value: "bottom-left", label: "Kiri bawah" },
  { value: "bottom-right", label: "Kanan bawah" },
];

const DEBOUNCE_MS = 400;
const DEFAULT_LOGO_ANCHOR: LogoValue["anchor"] = "top-right";
const DEFAULT_LOGO_SIZE = 160;
const DEFAULT_LOGO_OPACITY = 0.9;

function parseLogo(raw: unknown): LogoValue | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.asset_id !== "string" || !obj.asset_id) return null;
  const anchor =
    typeof obj.anchor === "string" &&
    LOGO_ANCHOR_OPTIONS.some((o) => o.value === obj.anchor)
      ? (obj.anchor as LogoValue["anchor"])
      : DEFAULT_LOGO_ANCHOR;
  return {
    enabled: typeof obj.enabled === "boolean" ? obj.enabled : true,
    asset_id: obj.asset_id,
    anchor,
    size: typeof obj.size === "number" && obj.size > 0 ? obj.size : DEFAULT_LOGO_SIZE,
    opacity:
      typeof obj.opacity === "number" && obj.opacity >= 0 && obj.opacity <= 1
        ? obj.opacity
        : DEFAULT_LOGO_OPACITY,
  };
}

export function LogoEditor({
  clip,
  locked,
  enqueue,
  onDraftStyle,
  registerFlush,
}: LogoEditorProps) {
  const serverStyle = useMemo(
    () => ((clip.effective_style ?? {}) as EffectiveStyle),
    [clip.effective_style],
  );
  const serverLogo = useMemo(() => parseLogo(serverStyle.logo), [serverStyle.logo]);

  const [pendingFields, setPendingFields] = useState<Partial<LogoValue>>({});
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const unsentRef = useRef<Partial<LogoValue>>({});
  const timerRef = useRef<number | null>(null);

  const displayLogo = useMemo(() => {
    if (!serverLogo) return null;
    if (Object.keys(pendingFields).length === 0) return serverLogo;
    return { ...serverLogo, ...pendingFields };
  }, [serverLogo, pendingFields]);

  const hasDraft = Object.keys(pendingFields).length > 0;
  useEffect(() => {
    if (!hasDraft || !displayLogo) {
      onDraftStyle?.(null);
      return;
    }
    onDraftStyle?.({ ...serverStyle, logo: displayLogo });
  }, [hasDraft, displayLogo, serverStyle, onDraftStyle]);

  useEffect(() => {
    return () => {
      onDraftStyle?.(null);
    };
  }, [onDraftStyle]);

  const flushPending = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    const entries = Object.entries(unsentRef.current) as Array<
      [keyof LogoValue, LogoValue[keyof LogoValue]]
    >;
    if (entries.length === 0) return;
    const sent = { ...unsentRef.current };
    if (typeof sent.size === "number") {
      sent.size = Math.max(24, Math.round(sent.size));
    }
    unsentRef.current = {};

    void enqueue((latest) => {
      const latestStyle = (latest.effective_style ?? {}) as EffectiveStyle;
      const latestLogo = parseLogo(latestStyle.logo);
      if (!latestLogo) return null;
      return {
        style_override: {
          ...latestStyle,
          logo: { ...latestLogo, ...sent },
        },
      };
    }).then((updated) => {
      setPendingFields((prev) => {
        const next = { ...prev };
        for (const [k, val] of entries) {
          if (!updated || Object.is(next[k], val)) {
            delete next[k];
          }
        }
        return next;
      });
    });
  }, [enqueue]);

  const flushRef = useRef(flushPending);
  flushRef.current = flushPending;

  useEffect(() => {
    registerFlush?.(() => flushRef.current());
    return () => {
      registerFlush?.(null);
      flushRef.current();
    };
  }, [registerFlush]);

  const scheduleField = <K extends keyof LogoValue>(key: K, value: LogoValue[K]) => {
    setPendingFields((prev) => ({ ...prev, [key]: value }));
    unsentRef.current = { ...unsentRef.current, [key]: value };
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
    }
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      flushRef.current();
    }, DEBOUNCE_MS);
  };

  const applyImmediate = (nextLogoPatch: Partial<LogoValue> | null) => {
    if (locked) return;
    flushRef.current();
    void enqueue((latest) => {
      const latestStyle = (latest.effective_style ?? {}) as EffectiveStyle;
      if (nextLogoPatch === null) {
        return {
          style_override: {
            ...latestStyle,
            logo: null,
          },
        };
      }
      const latestLogo = parseLogo(latestStyle.logo);
      const baseLogo: LogoValue = latestLogo ?? {
        enabled: true,
        asset_id: "",
        anchor: DEFAULT_LOGO_ANCHOR,
        size: DEFAULT_LOGO_SIZE,
        opacity: DEFAULT_LOGO_OPACITY,
      };
      return {
        style_override: {
          ...latestStyle,
          logo: { ...baseLogo, ...nextLogoPatch },
        },
      };
    });
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file || locked) return;
    setUploadError(null);
    setUploading(true);
    try {
      const asset = await uploadAsset(file);
      applyImmediate({
        enabled: true,
        asset_id: asset.id,
        anchor: DEFAULT_LOGO_ANCHOR,
        size: DEFAULT_LOGO_SIZE,
        opacity: DEFAULT_LOGO_OPACITY,
      });
    } catch (err) {
      setUploadError(
        err instanceof ApiError ? err.message : "Gagal mengunggah berkas logo.",
      );
    } finally {
      setUploading(false);
    }
  };

  const fileLabel = displayLogo ? "Ganti berkas" : "Pilih berkas";

  return (
    <div className="logo-editor">
      <div className="logo-editor-head">
        <h2 className="style-group-title caps">Logo</h2>
        <div className="logo-editor-actions">
          <label className={`btn-quiet logo-upload-label${locked || uploading ? " is-disabled" : ""}`}>
            <span>{uploading ? "Mengunggah..." : fileLabel}</span>
            <input
              type="file"
              aria-label={fileLabel}
              className="sr-only"
              accept="image/png,image/jpeg,image/webp"
              disabled={locked || uploading}
              onChange={(e) => void handleFileChange(e)}
            />
          </label>
          {displayLogo ? (
            <button
              type="button"
              className="link-act is-sub"
              disabled={locked || uploading}
              onClick={() => applyImmediate(null)}
            >
              Hapus logo
            </button>
          ) : null}
        </div>
      </div>

      {uploadError ? (
        <StatusNotice role="alert" title="GAGAL MENGUNGGAH LOGO" message={uploadError} />
      ) : null}

      {!displayLogo ? (
        <p className="key-footnote">
          Belum ada logo. Unggah PNG, JPG, atau WEBP maksimal 5 MB.
        </p>
      ) : (
        <div className="logo-editor-fields">
          <label className="style-check">
            <input
              type="checkbox"
              aria-label="Tampilkan logo"
              checked={displayLogo.enabled}
              disabled={locked}
              onChange={(e) => applyImmediate({ enabled: e.target.checked })}
            />
            <span>Tampilkan logo</span>
          </label>

          <div className="style-field-grid">
            <div className="style-field">
              <span className="style-label">Posisi</span>
              <EditorialDropdown
                ariaLabel="Posisi logo"
                value={displayLogo.anchor}
                options={LOGO_ANCHOR_OPTIONS}
                disabled={locked}
                onChange={(val) =>
                  applyImmediate({ anchor: val as LogoValue["anchor"] })
                }
              />
            </div>

            <label className="style-field">
              <span className="style-label">Ukuran (px)</span>
              <input
                type="number"
                aria-label="Ukuran logo (px)"
                min={24}
                max={800}
                value={displayLogo.size}
                disabled={locked}
                onChange={(e) => {
                  const n = Number(e.target.value);
                  if (Number.isFinite(n) && n > 0) {
                    scheduleField("size", Math.round(n));
                  }
                }}
              />
            </label>

            <label className="style-field">
              <span className="style-label">{`Kepekatan (${Math.round(displayLogo.opacity * 100)}%)`}</span>
              <input
                type="range"
                aria-label="Kepekatan logo"
                min={0}
                max={1}
                step={0.05}
                value={displayLogo.opacity}
                disabled={locked}
                onChange={(e) => scheduleField("opacity", Number(e.target.value))}
              />
            </label>
          </div>
        </div>
      )}
    </div>
  );
}
