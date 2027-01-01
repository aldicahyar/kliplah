import { useEffect, useId, useMemo, useRef, useState } from "react";
import type { ClipPiece } from "../../api/clips";
import { useFrameAt } from "../../api/cover";
import { useProjectPersonNames } from "../../api/names";
import type { LayoutSegment } from "../../lib/layoutEdit";
import type { PersonName } from "../../lib/nameLabel";
import { readPeople } from "../../lib/peopleSplit";
import type { TimeRange } from "../../lib/splitApply";
import type { OutputCanvas } from "../canvas";
import { SimilarShots } from "../split/SimilarShots";
import type { SplitOffer } from "../split/splitTargets";
import { useShotSearch } from "../split/useShotSearch";
import { NameFields } from "./NameFields";
import { nameTargets } from "./nameTargets";

export interface NamePickerProps {
  clipId: string;
  projectId: string | null;
  pieces: ClipPiece[];
  segment: LayoutSegment;
  segments: LayoutSegment[];
  at: number;
  outputCanvas?: OutputCanvas;
  onApply: (names: PersonName[], ranges: TimeRange[]) => void;
  onClose: () => void;
}

const DEFAULT_CANVAS: OutputCanvas = {
  id: "9:16",
  width: 1080,
  height: 1920,
  label: "9:16",
  note: "",
  safeAreaPct: { top: 8, bottom: 15, left: 5, right: 5 },
  legacyFraming: true,
};

function mergeSuggestions(
  apiNames: ReadonlyArray<{ name: string; role: string }>,
  segments: ReadonlyArray<LayoutSegment>,
): PersonName[] {
  const seen = new Set<string>();
  const out: PersonName[] = [];
  const push = (rawName: string | undefined, rawRole: string | undefined) => {
    const name = (rawName ?? "").trim();
    if (!name) return;
    const role = (rawRole ?? "").trim();
    const key = `${name.toLowerCase()}|${role.toLowerCase()}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ name, role });
  };
  for (const seg of segments) {
    if (seg.layout === "people_split") {
      for (const p of readPeople(seg.params)) push(p.name, p.role);
    } else if (seg.person) {
      push(seg.person.name, seg.person.role);
    }
  }
  for (const item of apiNames) push(item.name, item.role);
  return out;
}

/** Modal dialog to name one ordinary shot or 2-3 people in a split shot across similar camera shots. */
export function NamePicker({
  clipId,
  projectId,
  pieces,
  segment,
  segments,
  at,
  outputCanvas = DEFAULT_CANVAS,
  onApply,
  onClose,
}: NamePickerProps) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const closeRef = useRef<HTMLButtonElement | null>(null);
  const pressedOutsideRef = useRef(false);
  const titleId = useId();
  const isStack = segment.layout === "stack";
  const splitPeople = useMemo(
    () => (segment.layout === "people_split" ? readPeople(segment.params) : []),
    [segment.layout, segment.params],
  );
  const isSplit = splitPeople.length >= 2;
  const initialNames = useMemo<PersonName[]>(
    () =>
      isSplit
        ? splitPeople.map((p) => ({ name: p.name ?? "", role: p.role ?? "" }))
        : [{ name: segment.person?.name ?? "", role: segment.person?.role ?? "" }],
    [isSplit, splitPeople, segment.person],
  );
  const hadInitialName = initialNames.some((item) => item.name.trim().length > 0);
  const [values, setValues] = useState<PersonName[]>(initialNames);
  const [focusedRow, setFocusedRow] = useState(0);
  const [ticks, setTicks] = useState<ReadonlyMap<string, boolean>>(new Map());
  const { mutate: loadFrame, data: frame } = useFrameAt(clipId);
  const namesQuery = useProjectPersonNames(projectId);
  const search = useShotSearch(clipId, pieces);
  const part = useMemo(() => ({ start: segment.start, end: segment.end }), [segment.start, segment.end]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return undefined;
    const prev = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (!dialog.open) dialog.showModal();
    closeRef.current?.focus();
    return () => {
      dialog.close();
      prev?.focus();
    };
  }, []);

  useEffect(() => {
    loadFrame(at);
  }, [at, loadFrame]);

  const targets = useMemo(() => {
    if (isStack) {
      const emptyOffers: SplitOffer[] = [];
      return { own: part, offers: emptyOffers };
    }
    if (!search.shots) return null;
    return nameTargets({
      shots: search.shots,
      segments,
      part,
      at,
      initial: initialNames,
      splitPeople: isSplit ? splitPeople : undefined,
      isStack: false,
    });
  }, [isStack, search.shots, segments, part, at, initialNames, isSplit, splitPeople]);

  const suggestions = useMemo(
    () => mergeSuggestions(namesQuery.data?.names ?? [], segments),
    [namesQuery.data?.names, segments],
  );

  const isTicked = (offer: SplitOffer) => ticks.get(offer.id) ?? offer.checked;
  const tick = (offers: SplitOffer[], ticked: boolean) =>
    setTicks((prev) => new Map([...prev, ...offers.map((o) => [o.id, ticked] as const)]));
  const ticked = targets?.offers.filter(isTicked) ?? [];
  const count = ticked.length + 1;
  const hasMissingName = values.some((v) => v.name.trim() === "" && v.role.trim() !== "");
  const isClearing = values.every((v) => v.name.trim() === "" && v.role.trim() === "");
  const canApply = Boolean(targets) && !hasMissingName && (!isClearing || hadInitialName);
  const applyLabel = isClearing
    ? `Hapus nama di ${count} gambar`
    : targets
      ? `Pakai di ${count} gambar`
      : "Pakai";

  return (
    <dialog
      ref={dialogRef}
      className="split-dialog name-dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Escape") {
          e.preventDefault();
          onClose();
        }
      }}
      onMouseDown={(e) => {
        pressedOutsideRef.current = e.target === dialogRef.current;
      }}
      onClick={(e) => {
        if (e.target === dialogRef.current && pressedOutsideRef.current) onClose();
      }}
    >
      <div className="split-shell">
        <header className="split-head">
          <h2 id={titleId}>Nama orang</h2>
          <button ref={closeRef} type="button" className="editor-btn" aria-label="Tutup" onClick={onClose}>
            &times;
          </button>
        </header>
        <div className="split-body name-dialog-body">
          <NameFields
            values={values}
            isSplit={isSplit}
            splitPeople={splitPeople}
            frame={frame ?? null}
            outputCanvas={outputCanvas}
            suggestions={suggestions}
            suggestionsError={namesQuery.isError}
            onFocusRow={setFocusedRow}
            onChange={(idx, patch) =>
              setValues((prev) => prev.map((item, i) => (i === idx ? { ...item, ...patch } : item)))
            }
            onPickSuggestion={(entry) =>
              setValues((prev) => prev.map((item, i) => (i === focusedRow ? { ...entry } : item)))
            }
          />
        </div>
        {!isStack ? (
          <SimilarShots
            offers={targets?.offers ?? null}
            error={search.error}
            isTicked={isTicked}
            onTick={tick}
            onRetry={search.retry}
            onApplyPart={!hasMissingName && (!isClearing || hadInitialName) ? () => onApply(values, [part]) : undefined}
          />
        ) : null}
        <footer className="split-footer">
          <button type="button" className="btn-outline" onClick={onClose}>
            Batal
          </button>
          <button
            type="button"
            className="btn-signal"
            disabled={!canApply}
            onClick={() => {
              if (targets) onApply(values, [targets.own, ...ticked.flatMap((o) => o.ranges)]);
            }}
          >
            {applyLabel}
          </button>
        </footer>
      </div>
    </dialog>
  );
}
