import { useState, type MouseEvent as ReactMouseEvent } from "react";
import type { EditAction, EditDoc } from "../doc";
import type { Selection } from "../selection";
import { effectiveTransitions, TRANSITION_LABELS } from "../videoEffects";
import { BlockMenu, type BlockMenuItem } from "./BlockMenu";
export {
  buildEfekBlocks,
  efekTrackProps,
  type EffectTimelineBlock,
} from "./effectTrackDrop";

interface EffectJoinMarkersProps {
  doc: EditDoc;
  leadPx: number;
  pxPerSec: number;
  selection: Selection;
  hoverJoinIndex: number | null;
  locked: boolean;
  trimPending: boolean;
  onSelect: (sel: Selection) => void;
  dispatch?: (a: EditAction) => void;
}

/**
 * Renders interactive diamond transition markers, plain join ticks, selected range bar, and drop ghost on the Efek lane.
 */
export function EffectJoinMarkers({
  doc,
  leadPx,
  pxPerSec,
  selection,
  hoverJoinIndex,
  locked,
  trimPending,
  onSelect,
  dispatch,
}: EffectJoinMarkersProps) {
  const [menu, setMenu] = useState<{
    index: number;
    anchor: { x: number; y: number };
    triggerEl: HTMLElement | null;
  } | null>(null);

  if (doc.layout_segments.length < 2) return null;

  const selectedEff =
    selection?.kind === "transition"
      ? effectiveTransitions(doc.layout_segments, doc.effects).find(
          (tr) => tr.index === selection.index,
        ) ?? null
      : null;

  const menuItems: BlockMenuItem[] = menu
    ? [
        {
          id: "delete",
          label: "Hapus",
          disabled: locked || trimPending,
          onSelect: () => {
            dispatch?.({ type: "setTransition", index: menu.index, transition: null });
            onSelect(null);
          },
        },
      ]
    : [];

  return (
    <>
      {selectedEff ? (
        <span
          key={`tr-range-${selectedEff.index}`}
          data-testid={`transition-range-${selectedEff.index}`}
          className="editor-timeline-transition-range"
          style={{
            left: `${leadPx + (selectedEff.j - selectedEff.h) * pxPerSec}px`,
            width: `${selectedEff.h * 2 * pxPerSec}px`,
            pointerEvents: "none",
          }}
          aria-hidden="true"
        />
      ) : null}
      {hoverJoinIndex !== null && hoverJoinIndex >= 1 && hoverJoinIndex < doc.layout_segments.length ? (
        <span
          key={`tr-ghost-${hoverJoinIndex}`}
          data-testid={`transition-drop-ghost-${hoverJoinIndex}`}
          className="editor-timeline-transition is-ghost"
          style={{
            left: `${leadPx + doc.layout_segments[hoverJoinIndex].start * pxPerSec}px`,
            pointerEvents: "none",
          }}
          aria-hidden="true"
        />
      ) : null}
      {doc.layout_segments.slice(1).map((seg, offset) => {
        const joinIndex = offset + 1;
        const leftPx = leadPx + seg.start * pxPerSec;
        if (!seg.transition) {
          return (
            <span
              key={`join-tick-${joinIndex}`}
              data-testid={`join-tick-${joinIndex}`}
              className="editor-timeline-join-tick"
              style={{ left: `${leftPx}px` }}
              aria-hidden="true"
            />
          );
        }
        const selected = selection?.kind === "transition" && selection.index === joinIndex;
        const trLabel = TRANSITION_LABELS[seg.transition.type] ?? seg.transition.type;
        return (
          <button
            key={`tr-marker-${joinIndex}`}
            type="button"
            data-testid={`transition-marker-${joinIndex}`}
            data-transition-index={joinIndex}
            className={`editor-timeline-transition${selected ? " is-selected" : ""}`}
            style={{ left: `${leftPx}px` }}
            aria-label={`Transisi: ${trLabel}`}
            aria-pressed={selected}
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation();
              onSelect({ kind: "transition", index: joinIndex });
            }}
            onContextMenu={(e: ReactMouseEvent<HTMLButtonElement>) => {
              e.preventDefault();
              e.stopPropagation();
              onSelect({ kind: "transition", index: joinIndex });
              setMenu({
                index: joinIndex,
                anchor: { x: e.clientX, y: e.clientY },
                triggerEl: e.currentTarget,
              });
            }}
          />
        );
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

export function EffectTrackDecorations({
  lane,
  mode,
  doc,
  leadPx,
  pxPerSec,
  selection,
  hoverJoinIndex,
  locked,
  trimPending,
  onSelect,
  dispatch,
}: {
  lane: string;
  mode: "sederhana" | "lengkap";
  doc: EditDoc;
  leadPx: number;
  pxPerSec: number;
  selection: Selection;
  hoverJoinIndex: number | null;
  locked: boolean;
  trimPending: boolean;
  onSelect: (sel: Selection) => void;
  dispatch?: (a: EditAction) => void;
}) {
  if (lane === "efek") {
    return (
      <EffectJoinMarkers
        doc={doc}
        leadPx={leadPx}
        pxPerSec={pxPerSec}
        selection={selection}
        hoverJoinIndex={hoverJoinIndex}
        locked={locked}
        trimPending={trimPending}
        onSelect={onSelect}
        dispatch={dispatch}
      />
    );
  }
  if (lane === "bingkai" && mode === "lengkap") {
    return <BingkaiJoinTicks doc={doc} leadPx={leadPx} pxPerSec={pxPerSec} />;
  }
  return null;
}

/**
 * Draws non-interactive vertical ticks on Bingkai joins in Lengkap mode ONLY where a transition exists.
 */
export function BingkaiJoinTicks({
  doc,
  leadPx,
  pxPerSec,
}: {
  doc: EditDoc;
  leadPx: number;
  pxPerSec: number;
}) {
  if (doc.layout_segments.length < 2) return null;
  return (
    <>
      {doc.layout_segments.slice(1).map((seg, offset) => {
        if (!seg.transition) return null;
        const joinIndex = offset + 1;
        return (
          <span
            key={`bingkai-tick-${joinIndex}`}
            data-testid={`bingkai-join-tick-${joinIndex}`}
            className="editor-timeline-join-tick"
            style={{ left: `${leadPx + seg.start * pxPerSec}px`, pointerEvents: "none" }}
            aria-hidden="true"
          />
        );
      })}
    </>
  );
}
