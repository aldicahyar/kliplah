import { useState, type KeyboardEvent, type MouseEvent as ReactMouseEvent } from "react";
import { formatClock } from "../../lib/subtitleEdit";
import type { EditAction, EditDoc } from "../doc";
import type { Selection } from "../selection";
import { keyframeAtPlayhead, readStickerKeyframes } from "../stickerKeyframes";
import { BlockMenu, type BlockMenuItem } from "./BlockMenu";
import { useKeyframeDiamondDrag } from "./useKeyframeDiamondDrag";

const BLOCK_EPS_S = 1e-4;
// Match .editor-timeline-block geometry: top = row * 24 + 2, height = 20 -> center at row * 24 + 12.
const TRACK_ROW_HEIGHT_PX = 24;
const BLOCK_CENTER_OFFSET_PX = 12;

export interface KeyframeDiamondsProps {
  doc: EditDoc;
  blocks?: ReadonlyArray<{ id: string; row?: number }>;
  leadPx: number;
  pxPerSec: number;
  playerTime: number;
  snapEnabled: boolean;
  locked: boolean;
  trimPending: boolean;
  onSelect: (sel: Selection) => void;
  seek: (t: number) => void;
  dispatch?: (a: EditAction) => void;
  preview?: (a: EditAction) => void;
  commit?: () => void;
  cancel?: () => void;
}

/**
 * Interactive keyframe diamond buttons drawn along the Stiker lane for keyframes inside each block.
 */
export function KeyframeDiamonds({
  doc,
  blocks,
  leadPx,
  pxPerSec,
  playerTime,
  snapEnabled,
  locked,
  trimPending,
  onSelect,
  seek,
  dispatch,
  preview,
  commit,
  cancel,
}: KeyframeDiamondsProps) {
  const [menu, setMenu] = useState<{
    overlayId: string;
    index: number;
    anchor: { x: number; y: number };
    triggerEl: HTMLElement | null;
  } | null>(null);
  const { startDrag, consumeSuppressedClick } = useKeyframeDiamondDrag({
    preview,
    commit,
    cancel,
  });

  const stickers = doc.overlays.filter(
    (o) => o.type === "sticker" && readStickerKeyframes(o).length > 0,
  );
  if (stickers.length === 0) return null;

  const rowById = new Map<string, number>();
  if (blocks) {
    for (const blk of blocks) {
      rowById.set(blk.id, blk.row ?? 0);
    }
  }

  const menuItems: BlockMenuItem[] = menu
    ? [
        {
          id: "delete-kf",
          label: "Hapus keyframe",
          disabled: locked || trimPending,
          onSelect: () => {
            dispatch?.({
              type: "removeStickerKeyframe",
              id: menu.overlayId,
              index: menu.index,
              at: playerTime,
            });
          },
        },
      ]
    : [];

  return (
    <>
      {stickers.map((ov) => {
        const kfs = readStickerKeyframes(ov);
        const activeIdx = keyframeAtPlayhead(ov, playerTime);
        const blockLen = ov.end - ov.start;
        const row = rowById.get(ov.id) ?? 0;
        const topPx = row * TRACK_ROW_HEIGHT_PX + BLOCK_CENTER_OFFSET_PX;
        return kfs.map((kf, idx) => {
          if (kf.t < -BLOCK_EPS_S || kf.t > blockLen + BLOCK_EPS_S) return null;
          const absT = ov.start + kf.t;
          const leftPx = leadPx + absT * pxPerSec;
          const isActive = idx === activeIdx;
          const label = `Keyframe ${formatClock(absT)}`;

          const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>) => {
            if (e.key === "Delete" || e.key === "Backspace") {
              e.preventDefault();
              e.stopPropagation();
              // Stop native event too so window-level ClipEditor Delete shortcut never removes the sticker.
              e.nativeEvent.stopPropagation();
              if (!locked && !trimPending) {
                dispatch?.({
                  type: "removeStickerKeyframe",
                  id: ov.id,
                  index: idx,
                  at: playerTime,
                });
              }
              return;
            }
            if (e.key === "Enter") {
              e.preventDefault();
              e.stopPropagation();
              onSelect({ kind: "overlay", id: ov.id });
              seek(absT);
            }
          };

          const onPointerDown = (e: React.PointerEvent<HTMLButtonElement>) => {
            e.stopPropagation();
            if (e.button !== 0 || locked || trimPending) return;
            startDrag({
              event: e,
              overlayId: ov.id,
              index: idx,
              ovStart: ov.start,
              startT: kf.t,
              pxPerSec,
              playerTime,
              snapEnabled,
            });
          };

          return (
            <button
              key={`kf-${ov.id}-${idx}`}
              type="button"
              data-testid={`kf-diamond-${ov.id}-${idx}`}
              className={`editor-timeline-kf-diamond${isActive ? " is-active" : ""}`}
              style={{ left: `${leftPx}px`, top: `${topPx}px` }}
              aria-label={label}
              aria-pressed={isActive}
              onPointerDown={onPointerDown}
              onClick={(e) => {
                e.stopPropagation();
                if (consumeSuppressedClick()) return;
                onSelect({ kind: "overlay", id: ov.id });
                seek(absT);
              }}
              onKeyDown={onKeyDown}
              onContextMenu={(e: ReactMouseEvent<HTMLButtonElement>) => {
                e.preventDefault();
                e.stopPropagation();
                onSelect({ kind: "overlay", id: ov.id });
                setMenu({
                  overlayId: ov.id,
                  index: idx,
                  anchor: { x: e.clientX, y: e.clientY },
                  triggerEl: e.currentTarget,
                });
              }}
            />
          );
        });
      })}
      {menu ? (
        <BlockMenu
          anchor={menu.anchor}
          items={menuItems}
          onClose={() => {
            const trigger = menu.triggerEl;
            setMenu(null);
            trigger?.focus();
          }}
        />
      ) : null}
    </>
  );
}
