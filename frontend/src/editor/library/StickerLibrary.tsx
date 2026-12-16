import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { ApiError } from "../../api/client";
import {
  SYSTEM_KEYS,
  hideAsset,
  listImageAssets,
  uploadAsset,
  useEmoji,
  type AssetOut,
  type EmojiItem,
} from "../../api/system";
import {
  MAX_SHAPES,
  MAX_STICKERS,
  assetStickerSpec,
  countShapes,
  countStickers,
} from "../../lib/overlayEdit";
import type { EditAction, EditDoc } from "../doc";
import { nextOverlayId } from "../ids";
import type { Selection } from "../selection";
import {
  HOLLOW_KINDS,
  SHAPE_DEFAULTS,
  SHAPE_KINDS,
  SHAPE_LABELS,
  shapeContours,
  svgPath,
  type ShapeKind,
} from "../shapes";

export interface StickerLibraryProps {
  doc: EditDoc;
  locked: boolean;
  playerTime: number;
  dispatch: (action: EditAction) => void;
  onSelect: (sel: Selection) => void;
}

type SubTab = "emoji" | "bentuk" | "unggahan";
const EMOJI_GROUP_ORDER = ["Reaksi", "Tangan", "Simbol", "Benda"] as const;
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

function groupEmojiItems(items: EmojiItem[]): Array<{ group: string; items: EmojiItem[] }> {
  const byGroup = new Map<string, EmojiItem[]>();
  for (const g of EMOJI_GROUP_ORDER) byGroup.set(g, []);
  for (const item of items) {
    const g = item.group || "Benda";
    const list = byGroup.get(g) ?? [];
    list.push(item);
    byGroup.set(g, list);
  }
  const out: Array<{ group: string; items: EmojiItem[] }> = [];
  for (const [group, list] of byGroup) {
    if (list.length > 0) out.push({ group, items: list });
  }
  return out;
}

function shapePreviewPath(kind: ShapeKind): string {
  const def = SHAPE_DEFAULTS[kind];
  const hollow = def.fill === null && HOLLOW_KINDS.includes(kind as "rect" | "ellipse");
  const w = 48;
  const h = kind === "line" ? 6 : 36;
  const contours = shapeContours(kind, w, h, {
    hollow,
    outlineWidth: hollow ? 4 : 0,
  });
  return svgPath(contours);
}

export function StickerLibrary({
  doc,
  locked,
  playerTime,
  dispatch,
  onSelect,
}: StickerLibraryProps) {
  const [subTab, setSubTab] = useState<SubTab>("emoji");
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const queryClient = useQueryClient();

  const emojiQuery = useEmoji();
  const assetsQuery = useQuery({
    queryKey: SYSTEM_KEYS.imageAssets,
    queryFn: ({ signal }) => listImageAssets(signal),
    staleTime: 60_000,
    enabled: subTab === "unggahan",
  });

  const stickerCount = countStickers(doc.overlays);
  const shapeCount = countShapes(doc.overlays);
  const atStickerCap = stickerCount >= MAX_STICKERS;
  const atShapeCap = shapeCount >= MAX_SHAPES;

  const handleAddEmoji = (emoji: string) => {
    if (locked || atStickerCap) return;
    const id = nextOverlayId();
    dispatch({
      type: "addSticker",
      source: { kind: "emoji", emoji },
      t: playerTime,
      id,
    });
    onSelect({ kind: "overlay", id });
  };

  const handleAddShape = (shape: ShapeKind) => {
    if (locked || atShapeCap) return;
    const id = nextOverlayId();
    dispatch({
      type: "addShape",
      shape,
      t: playerTime,
      id,
    });
    onSelect({ kind: "overlay", id });
  };

  const handleAddAsset = (asset: AssetOut) => {
    if (locked || atStickerCap) return;
    const { source, size } = assetStickerSpec(asset);
    const id = nextOverlayId();
    dispatch({
      type: "addSticker",
      source,
      size,
      t: playerTime,
      id,
    });
    onSelect({ kind: "overlay", id });
  };

  const setStickerDragData = (e: React.DragEvent, payload: unknown) => {
    if (!e.dataTransfer) return;
    e.dataTransfer.effectAllowed = "copy";
    e.dataTransfer.setData("application/x-kliplah-sticker", JSON.stringify(payload));
  };

  const handleUploadChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file || locked) return;
    if (file.size > MAX_IMAGE_BYTES) {
      setUploadError("Ukuran berkas maksimal 5 MB.");
      return;
    }
    setUploadError(null);
    setUploading(true);
    try {
      await uploadAsset(file, "image");
      await queryClient.invalidateQueries({ queryKey: SYSTEM_KEYS.imageAssets });
    } catch (err) {
      setUploadError(err instanceof ApiError ? err.message : "Gagal mengunggah gambar.");
    } finally {
      setUploading(false);
    }
  };

  const handleConfirmDelete = async (assetId: string) => {
    if (locked) return;
    setUploadError(null);
    try {
      await hideAsset(assetId);
      setConfirmDeleteId(null);
      await queryClient.invalidateQueries({ queryKey: SYSTEM_KEYS.imageAssets });
    } catch (err) {
      setUploadError(err instanceof ApiError ? err.message : "Gagal menghapus gambar.");
    }
  };

  const groups = groupEmojiItems(emojiQuery.data ?? []);
  const assets = assetsQuery.data ?? [];

  return (
    <div className="editor-lib-section">
      <div className="editor-sticker-subtabs" role="tablist" aria-label="Jenis stiker">
        <button
          type="button"
          role="tab"
          aria-selected={subTab === "emoji"}
          className={`editor-btn${subTab === "emoji" ? " is-active" : ""}`}
          onClick={() => setSubTab("emoji")}
        >
          Emoji
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={subTab === "bentuk"}
          className={`editor-btn${subTab === "bentuk" ? " is-active" : ""}`}
          onClick={() => setSubTab("bentuk")}
        >
          Bentuk
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={subTab === "unggahan"}
          className={`editor-btn${subTab === "unggahan" ? " is-active" : ""}`}
          onClick={() => setSubTab("unggahan")}
        >
          Unggahan saya
        </button>
      </div>

      {subTab === "emoji" ? (
        <div className="editor-sticker-panel">
          {atStickerCap ? (
            <p className="editor-field-error" role="status">
              Batas 20 stiker per klip
            </p>
          ) : null}
          {groups.map((grp) => (
            <div key={grp.group} className="editor-sticker-group">
              <h3 className="editor-lib-heading caps">{grp.group}</h3>
              <div className="editor-sticker-emoji-grid">
                {grp.items.map((item) => (
                  <button
                    key={item.codepoints}
                    type="button"
                    className="editor-sticker-tile"
                    aria-label={`Stiker ${item.emoji}`}
                    disabled={locked || atStickerCap}
                    draggable={!locked && !atStickerCap}
                    onClick={() => handleAddEmoji(item.emoji)}
                    onDragStart={(e) => {
                      if (locked || atStickerCap) {
                        e.preventDefault();
                        return;
                      }
                      setStickerDragData(e, {
                        kind: "sticker",
                        source: { kind: "emoji", emoji: item.emoji },
                        size: 160,
                      });
                    }}
                  >
                    <img
                      src={item.file_url}
                      alt=""
                      className="editor-sticker-tile-img"
                      loading="lazy"
                      draggable={false}
                    />
                  </button>
                ))}
              </div>
            </div>
          ))}
        </div>
      ) : null}

      {subTab === "bentuk" ? (
        <div className="editor-sticker-panel">
          {atShapeCap ? (
            <p className="editor-field-error" role="status">
              Batas 30 bentuk per klip
            </p>
          ) : null}
          <div className="editor-sticker-shape-grid">
            {SHAPE_KINDS.map((kind) => {
              const def = SHAPE_DEFAULTS[kind];
              const hollow = def.fill === null;
              const hBox = kind === "line" ? 6 : 36;
              return (
                <button
                  key={kind}
                  type="button"
                  className="editor-sticker-shape-tile"
                  disabled={locked || atShapeCap}
                  draggable={!locked && !atShapeCap}
                  onClick={() => handleAddShape(kind)}
                  onDragStart={(e) => {
                    if (locked || atShapeCap) {
                      e.preventDefault();
                      return;
                    }
                    setStickerDragData(e, { kind: "shape", shape: kind });
                  }}
                >
                  <svg
                    viewBox={`0 0 48 ${hBox}`}
                    width={48}
                    height={36}
                    preserveAspectRatio="xMidYMid meet"
                    aria-hidden="true"
                  >
                    <path
                      d={shapePreviewPath(kind)}
                      fill={hollow ? def.outline_color : (def.fill ?? "#FFD400")}
                      fillRule="nonzero"
                      stroke={!hollow && def.outline_width > 0 ? def.outline_color : undefined}
                      strokeWidth={!hollow && def.outline_width > 0 ? 2 : 0}
                      paintOrder="stroke"
                      strokeLinejoin="round"
                    />
                  </svg>
                  <span className="editor-sticker-shape-label">{SHAPE_LABELS[kind]}</span>
                </button>
              );
            })}
          </div>
        </div>
      ) : null}

      {subTab === "unggahan" ? (
        <div className="editor-sticker-panel">
          {atStickerCap ? (
            <p className="editor-field-error" role="status">
              Batas 20 stiker per klip
            </p>
          ) : null}
          <div className="editor-lib-actions">
            <label className={`editor-btn${locked || uploading ? " is-disabled" : ""}`}>
              <span>{uploading ? "Mengunggah..." : "Unggah gambar"}</span>
              <input
                type="file"
                aria-label="Unggah gambar"
                className="sr-only"
                accept="image/png,image/jpeg,image/webp"
                disabled={locked || uploading}
                onChange={(e) => void handleUploadChange(e)}
              />
            </label>
          </div>
          <p className="key-footnote">PNG, JPG, atau WEBP (maksimal 5 MB).</p>
          {uploadError ? (
            <p className="editor-field-error" role="alert">
              {uploadError}
            </p>
          ) : null}
          <div className="editor-sticker-upload-list">
            {assets.map((asset) => {
              const displayName = asset.name || asset.id;
              return (
                <div key={asset.id} className="editor-sticker-upload-item">
                  <button
                    type="button"
                    className="editor-sticker-upload-pick"
                    aria-label={displayName}
                    disabled={locked || atStickerCap}
                    draggable={!locked && !atStickerCap}
                    onClick={() => handleAddAsset(asset)}
                    onDragStart={(e) => {
                      if (locked || atStickerCap) {
                        e.preventDefault();
                        return;
                      }
                      const { source, size } = assetStickerSpec(asset);
                      setStickerDragData(e, { kind: "sticker", source, size });
                    }}
                  >
                    <img
                      src={asset.url}
                      alt=""
                      className="editor-sticker-upload-thumb"
                      loading="lazy"
                      draggable={false}
                    />
                    <span className="editor-sticker-upload-name">{displayName}</span>
                  </button>
                  {confirmDeleteId === asset.id ? (
                    <div className="editor-sticker-upload-confirm">
                      <p className="key-footnote">
                        Hapus dari pustaka? Klip yang sudah memakainya tidak berubah.
                      </p>
                      <div className="editor-lib-actions">
                        <button
                          type="button"
                          className="editor-btn"
                          disabled={locked}
                          onClick={() => void handleConfirmDelete(asset.id)}
                        >
                          Ya, hapus
                        </button>
                        <button
                          type="button"
                          className="editor-btn"
                          disabled={locked}
                          onClick={() => setConfirmDeleteId(null)}
                        >
                          Batal
                        </button>
                      </div>
                    </div>
                  ) : (
                    <button
                      type="button"
                      className="editor-btn"
                      aria-label={`Hapus ${displayName}`}
                      disabled={locked}
                      onClick={() => setConfirmDeleteId(asset.id)}
                    >
                      Hapus
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      ) : null}
    </div>
  );
}
