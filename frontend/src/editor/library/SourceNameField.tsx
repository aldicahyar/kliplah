import { useEffect, useRef, useState } from "react";
import { ApiError } from "../../api/client";
import { useSaveProjectSource, useSourceNames, type SourceInfo, type SourcePatch } from "../../api/projectSource";
import { useNotice } from "../../components/notice/NoticeProvider";
import { MAX_SOURCE_NAME_CHARS, SOURCE_PLATFORMS } from "../sourceLabel";

const ORIGIN_TEXT: Record<SourceInfo["origin"], string> = {
  manual: "Diisi sendiri",
  youtube: "Otomatis dari YouTube",
  file: "Dibaca dari file",
  none: "Nama sumber belum ada. Isi nama supaya label dan kredit tampil.",
};
const SAVE_FAILED = "Sumber gagal disimpan.";

function originText(source: SourceInfo): string {
  return source.origin === "manual" && source.auto_name
    ? `Diisi sendiri. Otomatis: ${source.auto_name}`
    : ORIGIN_TEXT[source.origin];
}

/** Same cleaning as the server, to tell a real change from extra spaces. */
function cleanName(raw: string): string {
  return raw.trim().replace(/\s+/g, " ");
}

/** Saves changes of the source; an error shows in the panel, or as a notice once the panel is gone. */
function useSourceSave(projectId: string) {
  const { mutateAsync } = useSaveProjectSource(projectId);
  const { pushNotice } = useNotice();
  const [error, setError] = useState<string | null>(null);
  const mountedRef = useRef(true);
  const runningRef = useRef(0);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const save = async (patch: SourcePatch): Promise<boolean> => {
    setError(null);
    runningRef.current += 1;
    try {
      await mutateAsync(patch);
      pushNotice({ message: "Sumber disimpan." });
      return true;
    } catch (err) {
      const message = err instanceof ApiError ? err.message : SAVE_FAILED;
      if (mountedRef.current) setError(message);
      else pushNotice({ message });
      return false;
    } finally {
      runningRef.current -= 1;
    }
  };
  return { error, setError, save, runningRef };
}

/** The name being typed; it is saved on Enter, on leaving the field and when the panel closes. */
function useNameDraft(projectId: string, storedName: string) {
  const { error, setError, save, runningRef } = useSourceSave(projectId);
  const [draft, setDraftState] = useState<string | null>(null);
  const draftRef = useRef<string | null>(null);
  const sentRef = useRef<string | null>(null);

  const setDraft = (next: string | null) => {
    draftRef.current = next;
    setDraftState(next);
  };

  const saveDraft = async () => {
    const typed = draftRef.current;
    if (typed === null || typed === sentRef.current) return;
    const name = cleanName(typed);
    // While a save runs, the stored name is about to change, so typing it back is a change too.
    if (name === storedName && runningRef.current === 0) {
      setDraft(null);
      return;
    }
    sentRef.current = typed;
    const saved = await save({ source_name: name || null });
    if (sentRef.current === typed) sentRef.current = null;
    // Whatever was typed meanwhile stays.
    if (saved && draftRef.current === typed) setDraft(null);
  };

  const saveDraftRef = useRef(saveDraft);
  saveDraftRef.current = saveDraft;
  useEffect(() => () => void saveDraftRef.current(), []);

  const discard = () => {
    setDraft(null);
    setError(null);
  };
  return { draft, error, setDraft, save, saveDraft, discard };
}

interface UsedNamesProps {
  source: SourceInfo;
  locked: boolean;
  onPick: (patch: SourcePatch) => void;
}

/** Names of other projects; the one already in use here would be a choice that does nothing. */
function UsedNames({ source, locked, onPick }: UsedNamesProps) {
  const { data, isError } = useSourceNames(true);
  const current = source.name?.toLowerCase();
  const names = data?.filter((n) => n.platform !== source.platform || n.name.toLowerCase() !== current);
  if (isError) return <p className="key-footnote">Daftar nama yang pernah dipakai gagal dimuat.</p>;
  if (!names || names.length === 0) return null;
  return (
    <label className="editor-field">
      <span>Pernah dipakai</span>
      <select
        value=""
        disabled={locked}
        onChange={(e) => {
          const picked = names[Number(e.target.value)];
          if (picked) onPick({ source_name: picked.name, source_platform: picked.platform });
        }}
      >
        <option value="" disabled>
          Pilih nama
        </option>
        {names.map((item, index) => (
          <option key={`${item.platform}:${item.name}`} value={index}>
            {item.label_text}
          </option>
        ))}
      </select>
    </label>
  );
}

export interface SourceNameFieldProps {
  projectId: string;
  source: SourceInfo;
  locked: boolean;
}

export function SourceNameField({ projectId, source, locked }: SourceNameFieldProps) {
  const storedName = source.name ?? "";
  const { draft, error, setDraft, save, saveDraft, discard } = useNameDraft(projectId, storedName);
  const pick = (patch: SourcePatch) => {
    discard();
    void save(patch);
  };

  return (
    <>
      <label className="editor-field">
        <span>Nama sumber</span>
        <input
          type="text"
          value={draft ?? storedName}
          maxLength={MAX_SOURCE_NAME_CHARS}
          disabled={locked}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={() => void saveDraft()}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.nativeEvent.isComposing) void saveDraft();
            else if (e.key === "Escape") discard();
          }}
        />
      </label>
      {error ? (
        <p className="editor-field-error" role="alert">
          {error}
        </p>
      ) : null}
      <label className="editor-field">
        <span>Platform</span>
        <select
          value={source.platform ?? "lainnya"}
          disabled={locked}
          onChange={(e) => {
            const platform = SOURCE_PLATFORMS.find((p) => p.id === e.target.value);
            if (platform) void save({ source_platform: platform.id });
          }}
        >
          {SOURCE_PLATFORMS.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
      </label>
      <p className="source-origin">{originText(source)}</p>
      {source.overridden && source.origin !== "manual" ? (
        <p className="source-origin">Platform diubah sendiri.</p>
      ) : null}
      {source.overridden && source.auto_name ? (
        <button
          type="button"
          className="editor-btn"
          disabled={locked}
          onClick={() => pick({ source_name: null, source_platform: null })}
        >
          Kembalikan ke otomatis
        </button>
      ) : null}
      {source.suggestion ? (
        <div className="source-suggestion">
          <span>{`Nama di dalam file: ${source.suggestion}`}</span>
          <button
            type="button"
            className="editor-btn"
            disabled={locked}
            onClick={() => pick({ source_name: source.suggestion })}
          >
            Pakai
          </button>
        </div>
      ) : null}
      {source.auto_name ? null : <UsedNames source={source} locked={locked} onPick={pick} />}
      <p className="key-footnote">Berlaku untuk semua klip dan versi di project ini.</p>
    </>
  );
}
