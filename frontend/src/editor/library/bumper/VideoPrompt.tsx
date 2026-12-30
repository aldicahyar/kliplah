import { useBumperVideoPrompts, useStartVideoPrompt } from "../../../api/bumper";
import type { BumperPosition } from "../../bumper/bumperDoc";
import { CoverError, CoverStatus } from "../cover/CoverNotes";
import { AI_WRITING, WRITING_STOPPED } from "../cover/coverTexts";
import { PromptText } from "../cover/PromptText";
import { useServerTask } from "../cover/useCoverTask";

export interface VideoPromptProps {
  clipId: string;
  position: BumperPosition;
}

/** A description of a fitting video, for a service that can make one. */
export function VideoPrompt({ clipId, position }: VideoPromptProps) {
  const prompts = useBumperVideoPrompts(clipId);
  const starting = useStartVideoPrompt(clipId);
  const prompt = prompts.data?.[position];
  const writing = useServerTask({
    part: prompt,
    unreachable: prompts.isError,
    stoppedText: WRITING_STOPPED,
    starting,
    start: () => starting.mutate(position),
  });
  return (
    <>
      <button type="button" className="editor-btn" disabled={writing.running} onClick={writing.start}>
        Buat prompt video
      </button>
      <CoverStatus text={writing.running ? AI_WRITING : null} />
      <CoverError text={writing.error ?? prompts.error?.message ?? null} />
      {prompt?.text ? (
        <PromptText
          label="Prompt video"
          text={prompt.text}
          hint="Tempel di layanan video pilihan Anda, lalu unggah hasilnya di sini."
        />
      ) : null}
    </>
  );
}
