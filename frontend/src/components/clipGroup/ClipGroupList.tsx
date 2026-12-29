import { Fragment, type ReactNode } from "react";
import type { ClipCrossItem } from "../../api/clips";
import { buildClipRows, type ClipRowModel } from "../../lib/clipGroups";
import type { VersionDisclosure } from "../../lib/useVersionDisclosure";
import { VersionToggle } from "./VersionToggle";

/** Group props that a page passes on to its ClipRow. */
export interface ClipRowSlot {
  row: ClipRowModel;
  isLastInGroup: boolean;
  versionToggle?: ReactNode;
}

export interface ClipGroupListProps {
  items: ClipCrossItem[];
  selectedIds: string[];
  disclosure: Pick<VersionDisclosure, "isOpen" | "toggle">;
  /** Must return an element keyed by the clip id. */
  renderRow: (slot: ClipRowSlot, index: number) => ReactNode;
}

/** Clip list in which the versions of a primary clip sit in a region that its toggle opens and closes. */
export function ClipGroupList({ items, selectedIds, disclosure, renderRow }: ClipGroupListProps) {
  const rows = buildClipRows(items);
  return (
    <div className="clip-list">
      {rows.map((row, index) => {
        if (row.primary !== null) return null;
        const primaryId = row.clip.id;
        const versionRows = rows.filter((other) => other.primary?.id === primaryId);
        if (versionRows.length === 0) return renderRow({ row, isLastInGroup: true }, index);

        const open = disclosure.isOpen(primaryId);
        const regionId = `versions-${primaryId}`;
        const versionToggle = (
          <VersionToggle
            versions={versionRows.map((versionRow) => versionRow.clip)}
            selectedIds={selectedIds}
            open={open}
            controlsId={regionId}
            onToggle={() => disclosure.toggle(primaryId)}
          />
        );
        return (
          <Fragment key={primaryId}>
            {renderRow({ row, isLastInGroup: false, versionToggle }, index)}
            <div id={regionId} hidden={!open}>
              {open
                ? versionRows.map((versionRow, position) =>
                    renderRow(
                      { row: versionRow, isLastInGroup: position === versionRows.length - 1 },
                      rows.indexOf(versionRow),
                    ),
                  )
                : null}
            </div>
          </Fragment>
        );
      })}
    </div>
  );
}
