import { useCallback, useRef } from "react";
import type { EditAction } from "../doc";
import type { UseEditorDocResult } from "../useEditorDoc";
import { readRememberedVolumes, rememberVolume, type RememberedVolumes } from "./rememberedVolumes";

function withRememberedVolume(action: EditAction): EditAction {
  switch (action.type) {
    case "setMusic":
      return { ...action, volume: readRememberedVolumes().music };
    case "addSfx":
    case "replaceAutoSfx":
      return { ...action, busVolume: readRememberedVolumes().sfx };
    default:
      return action;
  }
}

/**
 * Wraps the editor document so that the volume the user last settled on is remembered, and offered
 * to every action that places a sound. The reducer decides whether that sound is the first one.
 */
export function useRememberedVolumes(editor: UseEditorDocResult): UseEditorDocResult {
  const { dispatch, preview, commit, cancel, undo, redo } = editor;
  /** The editor ignores every change now, so there is no volume to remember either. */
  const frozen = editor.locked || editor.trimPending;
  // The volume under a slider that is still being dragged; it counts only once the slider is released.
  const slidingRef = useRef<{ target: keyof RememberedVolumes; value: number } | null>(null);

  const dispatchWithVolume = useCallback(
    (action: EditAction) => dispatch(withRememberedVolume(action)),
    [dispatch],
  );

  const previewVolume = useCallback(
    (action: EditAction) => {
      if (action.type === "setAudioVolume" && action.target !== "voice" && !frozen) {
        slidingRef.current = { target: action.target, value: action.value };
      }
      preview(action);
    },
    [preview, frozen],
  );

  const commitVolume = useCallback(() => {
    commit();
    const settled = slidingRef.current;
    slidingRef.current = null;
    if (settled && !frozen) rememberVolume(settled.target, settled.value);
  }, [commit, frozen]);

  const cancelVolume = useCallback(() => {
    slidingRef.current = null;
    cancel();
  }, [cancel]);

  const undoVolume = useCallback(() => {
    slidingRef.current = null;
    undo();
  }, [undo]);

  const redoVolume = useCallback(() => {
    slidingRef.current = null;
    redo();
  }, [redo]);

  return {
    ...editor,
    dispatch: dispatchWithVolume,
    preview: previewVolume,
    commit: commitVolume,
    cancel: cancelVolume,
    undo: undoVolume,
    redo: redoVolume,
  };
}
