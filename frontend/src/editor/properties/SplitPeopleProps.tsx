import { readPeople, zoomPerson } from "../../lib/peopleSplit";
import type { LayoutSegment } from "../../lib/layoutEdit";
import type { EditAction } from "../doc";
import { SplitPeopleList } from "../split/SplitPeopleList";

export interface SplitPeoplePropsView {
  index: number;
  segment: LayoutSegment;
  locked: boolean;
  dispatch: (action: EditAction) => void;
  /** Shows the change now; it is saved after a pause or by `onFlush`. */
  onPreview: (action: EditAction) => void;
  onFlush: () => void;
  onEditPeople?: () => void;
  onEditNames?: () => void;
}

/** The people of a split part. */
export function SplitPeopleProps({
  index,
  segment,
  locked,
  dispatch,
  onPreview,
  onFlush,
  onEditPeople,
  onEditNames,
}: SplitPeoplePropsView) {
  const people = readPeople(segment.params);

  const zoom = (person: number, value: number) =>
    onPreview({ type: "setSplitPerson", index, person, value: zoomPerson(people[person], value) });

  return (
    <>
      <SplitPeopleList
        people={people}
        disabled={locked}
        onZoom={zoom}
        onZoomEnd={onFlush}
        onMove={(from, to) => {
          onFlush();
          dispatch({ type: "moveSplitPerson", index, from, to });
        }}
      />
      <button type="button" className="editor-btn" disabled={locked || !onEditPeople} onClick={onEditPeople}>
        Ubah orang
      </button>
      {onEditNames ? (
        <button type="button" className="editor-btn" disabled={locked} onClick={onEditNames}>
          Nama orang
        </button>
      ) : null}
    </>
  );
}
