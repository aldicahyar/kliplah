import { useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import { useProjects } from "../../api/projects";
import { useVersionDelete } from "../../components/clipGroup/VersionDeleteProvider";
import { ConfirmDialog } from "../../components/ConfirmDialog";
import { fetchAllClipsForSearch } from "../../lib/search";
import { useOpenRef } from "../library/useOpenRef";
import type { ClipAudio } from "./clipAudio";
import { buildCopyGroups, copyDoneMessage, defaultTicked } from "./copyTargets";
import { CopyMusicList } from "./CopyMusicList";
import { copyMusicTo, joinCopied, type CopiedClip, type CopyHooks } from "./copyMusicRun";

export interface CopyMusicDialogProps {
  clipId: string;
  projectId: string | null;
  audio: ClipAudio;
  songName: string;
  onSaved: CopyHooks["onSaved"];
  /** Called once, when the dialog is over: with every clip that got the music, in all rounds. */
  onFinish: (copied: CopiedClip[], failedCount: number) => void;
}

/** Not under ["clips", "list"]: `replaceClipInLists` expects pages there, and this is a plain array. */
const TARGETS_KEY = ["clips", "copy-music"] as const;
const UNAVAILABLE_STATUSES = new Set(["archived", "restoring"]);

function useCopyGroups(clipId: string, projectId: string | null) {
  const clips = useQuery({
    queryKey: TARGETS_KEY,
    queryFn: ({ signal }) => fetchAllClipsForSearch(signal),
    staleTime: 0,
    gcTime: 0,
  });
  const projects = useProjects({ refetchInterval: false });
  const { hiddenIds } = useVersionDelete();
  const groups = useMemo(() => {
    if (!clips.data || !projects.data) return null;
    const unavailable = projects.data.filter((p) => UNAVAILABLE_STATUSES.has(p.status)).map((p) => p.id);
    const visible = clips.data.filter((clip) => !hiddenIds.has(clip.id));
    return buildCopyGroups(visible, { clipId, projectId }, new Set(unavailable));
  }, [clips.data, projects.data, hiddenIds, clipId, projectId]);
  return {
    groups,
    error: clips.error ?? projects.error,
    reload: () => Promise.all([clips.refetch(), projects.refetch()]),
  };
}

export function CopyMusicDialog({
  clipId,
  projectId,
  audio,
  songName,
  onSaved,
  onFinish,
}: CopyMusicDialogProps) {
  const { groups, error, reload } = useCopyGroups(clipId, projectId);
  /** Null until the user changes something: the default follows the list. */
  const [ticked, setTicked] = useState<ReadonlySet<string> | null>(null);
  const [failed, setFailed] = useState<Record<string, string>>({});
  const [copied, setCopied] = useState<CopiedClip[]>([]);
  const [progress, setProgress] = useState<{ step: number; total: number } | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const openRef = useOpenRef();

  const chosen = useMemo(() => ticked ?? defaultTicked(groups ?? []), [ticked, groups]);
  const targets = (groups ?? [])
    .flatMap((group) => group.targets)
    .filter((target) => !target.blocked && chosen.has(target.id));

  /** What the user has not been told in a notice yet: failures are first shown in the rows. */
  const untoldRef = useRef<{ copied: CopiedClip[]; failedCount: number } | null>(null);
  const onFinishRef = useRef(onFinish);
  onFinishRef.current = onFinish;

  // Leaving the editor takes the rows away, so what they said goes into a notice.
  useEffect(
    () => () => {
      const untold = untoldRef.current;
      untoldRef.current = null;
      if (untold) onFinishRef.current(untold.copied, untold.failedCount);
    },
    [],
  );

  const run = async () => {
    const total = targets.length;
    untoldRef.current = null;
    setProgress({ step: 1, total });
    // The pressed button is disabled now; without this the focus would leave the dialog.
    listRef.current?.focus();
    const result = await copyMusicTo(targets, audio, {
      onStep: (step) => setProgress({ step, total }),
      onSaved,
    });
    const all = joinCopied(copied, result.copied);
    const failedIds = Object.keys(result.failed);
    if (failedIds.length === 0 || !openRef.current) {
      onFinish(all, failedIds.length);
      return;
    }
    setCopied(all);
    setFailed(result.failed);
    setTicked(new Set(result.retry));
    untoldRef.current = { copied: all, failedCount: failedIds.length };
    await reload();
    setProgress(null);
  };

  const close = () => {
    if (progress) return;
    untoldRef.current = null;
    onFinish(copied, 0);
  };

  const hasFailed = Object.keys(failed).length > 0;
  return (
    <ConfirmDialog
      open
      title="Pakai musik ini di klip lain"
      body={
        `Lagu: ${songName}. Musik ${audio.music_volume}%, suara asli ${audio.voice_volume}%, ` +
        `efek suara ${audio.sfx_volume}%. Efek suara di klip lain tidak dihapus atau digeser.`
      }
      confirmLabel={
        progress ? `Memasang ${progress.step} dari ${progress.total}...` : `Pakai di ${targets.length} klip`
      }
      cancelLabel={hasFailed ? "Tutup" : "Batal"}
      onConfirm={() => void run()}
      onClose={close}
      pending={progress !== null}
      confirmDisabled={targets.length === 0}
    >
      {hasFailed ? (
        <p className="editor-copy-music-note" role="status">
          {copied.length > 0 ? `${copyDoneMessage(copied.length)} ` : ""}
          Alasan klip yang gagal ada di bawah namanya.
        </p>
      ) : null}
      {groups ? (
        <CopyMusicList
          listRef={listRef}
          groups={groups}
          ticked={chosen}
          failed={failed}
          disabled={progress !== null}
          onTicked={setTicked}
        />
      ) : null}
      {!groups && error ? (
        <div className="editor-copy-music-note" role="alert">
          <p>{`Daftar klip gagal dimuat. ${error.message}`}</p>
          <button type="button" className="editor-btn" onClick={() => void reload()}>
            Coba lagi
          </button>
        </div>
      ) : null}
      {!groups && !error ? (
        <p className="editor-copy-music-note" role="status">
          Memuat daftar klip...
        </p>
      ) : null}
    </ConfirmDialog>
  );
}
