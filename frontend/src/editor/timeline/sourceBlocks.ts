import { formatClock } from "../../lib/subtitleEdit";
import type { EditDoc } from "../doc";
import { readSourceLabel, sourceLabelWindow } from "../sourceLabel";

/** The one block of the "Sumber" lane, or none while the label does not show. */
export function buildSourceBlocks(
  doc: Pick<EditDoc, "source_label_on" | "style">,
  projectStyle: Record<string, unknown> | undefined,
  text: string,
  durationS: number,
) {
  if (!doc.source_label_on || !text) return [];
  const { start, end } = sourceLabelWindow(readSourceLabel(doc.style, projectStyle).timing, durationS);
  return [
    {
      lane: "sumber" as const,
      kind: "source" as const,
      id: "source",
      index: 0,
      start,
      end,
      label: text,
      accessibleName: `Label sumber, ${formatClock(start)} sampai ${formatClock(end)}`,
      selection: { kind: "source" as const },
    },
  ];
}
