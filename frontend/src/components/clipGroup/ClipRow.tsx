import type { ClipRowModel } from "../../lib/clipGroups";
import { ClipEntry, type ClipEntryProps } from "../ClipEntry";
import { VersionRow } from "./VersionRow";

export type ClipRowProps = ClipEntryProps & {
  row: ClipRowModel;
  expanded?: boolean;
  isLastInGroup?: boolean;
};

/** Renders a full ClipEntry for primary/solo/orphan rows, or an indented VersionRow beneath its primary. */
export function ClipRow({ row, expanded = false, isLastInGroup = false, ...entryProps }: ClipRowProps) {
  if (row.primary === null) {
    return <ClipEntry {...entryProps} />;
  }
  const wrapClass = isLastInGroup
    ? "version-row-wrap version-row-wrap--last"
    : "version-row-wrap";

  return (
    <div className={wrapClass}>
      {expanded ? (
        <ClipEntry {...entryProps} />
      ) : (
        <VersionRow
          clip={entryProps.clip}
          primary={row.primary}
          selected={entryProps.selected}
          onToggleSelect={entryProps.onToggleSelect}
          focused={entryProps.focused}
          highlighted={entryProps.highlighted}
          leaving={entryProps.leaving}
          onFocus={entryProps.onFocus}
          previewEnabled={entryProps.previewEnabled}
          isPreviewOpen={entryProps.isPreviewOpen}
          onTogglePreview={entryProps.onTogglePreview}
          trimPieces={entryProps.trimPieces}
          actions={entryProps.actions}
          metaExtra={entryProps.metaExtra}
          footerExtra={entryProps.footerExtra}
        />
      )}
    </div>
  );
}
