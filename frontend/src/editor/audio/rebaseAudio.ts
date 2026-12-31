import { deepEqual, type EditDoc } from "../doc";
import type { History } from "../history";
import type { ClipAudio } from "./clipAudio";

/** `doc` with the audio the server has now, unless the user changed the audio of that document. */
export function rebaseAudio(doc: EditDoc, previous: ClipAudio, next: ClipAudio): EditDoc {
  return deepEqual(doc.audio, previous) ? { ...doc, audio: next } : doc;
}

/** The undo steps too: undoing an older edit must not throw away audio that came from outside. */
export function rebaseHistoryAudio(history: History, previous: ClipAudio, next: ClipAudio): History {
  const rebase = (doc: EditDoc) => rebaseAudio(doc, previous, next);
  return { past: history.past.map(rebase), future: history.future.map(rebase) };
}
