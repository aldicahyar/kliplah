import type { Ref } from "react";
import { EditorialCheckbox } from "../../components/EditorialCheckbox";
import { targetLabel, type CopyGroup, type CopyTarget } from "./copyTargets";

export interface CopyMusicListProps {
  listRef: Ref<HTMLDivElement>;
  groups: CopyGroup[];
  ticked: ReadonlySet<string>;
  /** Clip id to the reason it failed. */
  failed: Record<string, string>;
  disabled: boolean;
  onTicked: (next: ReadonlySet<string>) => void;
}

interface GroupProps extends Omit<CopyMusicListProps, "listRef" | "groups"> {
  group: CopyGroup;
}

function changed(ticked: ReadonlySet<string>, targets: CopyTarget[], on: boolean): Set<string> {
  const next = new Set(ticked);
  for (const { id } of targets) {
    if (on) next.add(id);
    else next.delete(id);
  }
  return next;
}

function ToggleAll({ group, ticked, disabled, onTicked }: Omit<GroupProps, "failed">) {
  const usable = group.targets.filter((target) => !target.blocked);
  if (usable.length === 0) return null;
  const allTicked = usable.every((target) => ticked.has(target.id));
  const label = allTicked ? "Kosongkan" : "Pilih semua";
  return (
    <button
      type="button"
      className="editor-btn"
      aria-label={`${label} di ${group.title}`}
      disabled={disabled}
      onClick={() => onTicked(changed(ticked, usable, !allTicked))}
    >
      {label}
    </button>
  );
}

function Rows({ group, ticked, failed, disabled, onTicked }: GroupProps) {
  return (
    <ul className="editor-copy-music-rows">
      {group.targets.map((target) => (
        <li key={target.id} className={target.blocked ? "is-blocked" : undefined}>
          <EditorialCheckbox
            checked={!target.blocked && ticked.has(target.id)}
            disabled={disabled || target.blocked !== null}
            label={targetLabel(target)}
            onChange={(on) => onTicked(changed(ticked, [target], on))}
          />
          {failed[target.id] ? (
            <p className="editor-field-error" role="alert">
              {failed[target.id]}
            </p>
          ) : null}
        </li>
      ))}
    </ul>
  );
}

function Group(props: GroupProps) {
  const { group, failed } = props;
  if (group.current) {
    return (
      <section className="editor-copy-music-group" aria-label={group.title}>
        <div className="editor-copy-music-head">
          <h3 className="editor-lib-heading caps">{group.title}</h3>
          <ToggleAll {...props} />
        </div>
        <Rows {...props} />
      </section>
    );
  }
  const hasFailed = group.targets.some((target) => failed[target.id]);
  return (
    <details className="editor-copy-music-group" open={hasFailed || undefined}>
      <summary>{`${group.title} (${group.targets.length} klip)`}</summary>
      <ToggleAll {...props} />
      <Rows {...props} />
    </details>
  );
}

/** The clips that can get the music, per video. */
export function CopyMusicList({ listRef, groups, ...rest }: CopyMusicListProps) {
  return (
    <div ref={listRef} className="editor-copy-music-list" role="group" aria-label="Pilih klip" tabIndex={-1}>
      {groups.length === 0 ? <p>Belum ada klip lain.</p> : null}
      {groups.map((group) => (
        <Group key={group.key} group={group} {...rest} />
      ))}
    </div>
  );
}
