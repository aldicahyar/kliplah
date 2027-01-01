import { memo, useSyncExternalStore } from "react";
import type { ClipPiece, ClipWithStyleOut } from "../../api/clips";
import { activeLayoutAt, type TranscriptSentence } from "../../lib/clipPreview";
import type { SourceSize } from "../../lib/framing";
import type { LayoutSegment } from "../../lib/layoutEdit";
import { DEFAULT_CANVAS, type OutputCanvas } from "../canvas";
import type { DocContext, EditAction, EditDoc } from "../doc";
import type { PlayheadStore } from "../playheadStore";
import { lineLanguage, titleLanguage } from "../keyword/keywordDoc";
import type { KeywordStyleControls } from "../keyword/useKeywordStyle";
import { lineCaptionLanguage } from "../captionLanguage";
import { readClipFilter } from "../colorFilter";
import type { Selection } from "../selection";
import type { TrimResult } from "../useEditorDoc";
import type { SoundCatalog } from "../audio/soundCatalog";
import type { QuietState } from "../audio/autoLevel";
import type { EditorAudioState } from "../audio/useEditorAudio";
import type { SoundAudition } from "../audio/useSoundAudition";
import { ClipProps } from "./ClipProps";
import { HookProps } from "./HookProps";
import { LabelProps } from "./LabelProps";
import { LineProps } from "./LineProps";
import { LogoProps } from "./LogoProps";
import { MusicProps } from "./MusicProps";
import { NameLabelProps } from "./NameLabelProps";
import { OtherOverlayProps } from "./OtherOverlayProps";
import { PartProps } from "./PartProps";
import { SfxProps } from "./SfxProps";
import { ShapeProps } from "./ShapeProps";
import { SourceLabelProps } from "./SourceLabelProps";
import { StickerProps } from "./StickerProps";
import { TransitionProps } from "./TransitionProps";
import { ZoomProps } from "./ZoomProps";

export interface PropertiesPanelProps {
  clip: ClipWithStyleOut;
  doc: EditDoc;
  ctx: DocContext;
  locked: boolean;
  trimPending: boolean;
  selection: Selection;
  onSelect: (sel: Selection) => void;
  dispatch: (a: EditAction) => void;
  keywords: KeywordStyleControls;
  preview: (a: EditAction) => void;
  commit: () => void;
  trim: (pieces: ClipPiece[]) => Promise<TrimResult>;
  sentences: TranscriptSentence[];
  sourceDuration: number | null;
  sourceSize?: SourceSize | null;
  outputCanvas?: OutputCanvas;
  projectMinSec?: number | null;
  projectMaxSec?: number | null;
  projectStyle?: Record<string, unknown>;
  sourceLabelText?: string;
  onOpenStyle: () => void;
  onCopyMusic?: () => void;
  playheadStore?: PlayheadStore;
  onSeek?: (t: number) => void;
  sounds?: SoundCatalog;
  editorAudio?: EditorAudioState;
  quiet?: QuietState;
  audition?: SoundAudition;
  voiceLoudnessError?: boolean;
  onRetryVoiceLoudness?: () => void;
  onOpenSplit?: (index: number, playerTime: number) => void;
  onOpenNames?: (index: number, playerTime: number) => void;
}

const noopSubscribe = () => () => {};

function PartPropsWithPieceSource({
  hasSeveralSources,
  layoutSegments,
  playheadStore,
  segment,
  sourceSize,
  ...rest
}: Omit<Parameters<typeof PartProps>[0], "sourceSize" | "segment"> & {
  hasSeveralSources: boolean;
  layoutSegments: LayoutSegment[];
  playheadStore?: PlayheadStore;
  segment: LayoutSegment;
  sourceSize: SourceSize | null;
}) {
  // Primitive selector: re-renders only when the playhead crosses into another compilation piece.
  const activePiece = useSyncExternalStore(
    hasSeveralSources && playheadStore ? playheadStore.subscribe : noopSubscribe,
    () =>
      hasSeveralSources && playheadStore
        ? activeLayoutAt(layoutSegments, playheadStore.get())?.piece_index
        : undefined,
    () => undefined,
  );
  // `sourceSize` belongs to the piece on screen, so it says nothing about a part cut from another project.
  const isOtherSource = hasSeveralSources && segment.piece_index !== activePiece;
  const partSourceSize = isOtherSource ? null : sourceSize;
  return <PartProps segment={segment} sourceSize={partSourceSize} {...rest} />;
}

export const PropertiesPanel = memo(function PropertiesPanel({
  clip,
  doc,
  ctx,
  locked,
  trimPending,
  selection,
  onSelect,
  dispatch,
  keywords,
  preview,
  commit,
  trim,
  sentences,
  sourceDuration,
  sourceSize = null,
  outputCanvas = DEFAULT_CANVAS,
  projectMinSec = null,
  projectMaxSec = null,
  projectStyle,
  sourceLabelText = "",
  onOpenStyle,
  onCopyMusic,
  playheadStore,
  onSeek,
  sounds,
  editorAudio,
  quiet,
  audition,
  voiceLoudnessError,
  onRetryVoiceLoudness,
  onOpenSplit,
  onOpenNames,
}: PropertiesPanelProps) {
  if (selection?.kind === "overlay") {
    const overlay = doc.overlays.find((o) => o.id === selection.id);
    if (overlay) {
      if (overlay.type === "label") {
        return (
          <LabelProps
            overlay={overlay}
            docStyle={doc.style}
            language={ctx.language}
            duration={ctx.duration}
            locked={locked}
            dispatch={dispatch}
            preview={preview}
            commit={commit}
            onSelect={onSelect}
          />
        );
      }
      if (overlay.type === "shape") {
        return (
          <ShapeProps
            overlay={overlay}
            locked={locked}
            dispatch={dispatch}
            preview={preview}
            commit={commit}
            onSelect={onSelect}
          />
        );
      }
      if (overlay.type === "sticker") {
        return (
          <StickerProps
            key={selection.id}
            overlay={overlay}
            playheadStore={playheadStore}
            onSeek={onSeek}
            locked={locked}
            dispatch={dispatch}
            preview={preview}
            commit={commit}
            onSelect={onSelect}
          />
        );
      }
      return (
        <OtherOverlayProps
          overlay={overlay}
          locked={locked}
          dispatch={dispatch}
          onSelect={onSelect}
        />
      );
    }
  }

  if (selection?.kind === "hook") {
    return (
      <HookProps
        doc={doc}
        hookOptions={clip.hook_options ?? []}
        language={ctx.language}
        titleLanguage={titleLanguage(doc, ctx)}
        keywords={keywords}
        locked={locked}
        dispatch={dispatch}
        preview={preview}
        commit={commit}
      />
    );
  }

  if (selection?.kind === "line") {
    const line = doc.subtitles.find((l) => l.id === selection.id);
    if (line) {
      return (
        <LineProps
          line={line}
          docStyle={doc.style}
          number={doc.subtitles.indexOf(line) + 1}
          language={lineCaptionLanguage(line, doc.style, ctx)}
          textLanguage={lineLanguage(line, ctx)}
          locked={locked}
          dispatch={dispatch}
          onOpenStyle={onOpenStyle}
        />
      );
    }
  }

  if (selection?.kind === "part") {
    const segment = doc.layout_segments[selection.index];
    if (segment) {
      return (
        <PartPropsWithPieceSource
          key={selection.index}
          index={selection.index}
          segment={segment}
          hasSeveralSources={new Set(doc.pieces.map((p) => p.project_id ?? clip.project_id)).size > 1}
          layoutSegments={doc.layout_segments}
          playheadStore={playheadStore}
          clipColorFilter={readClipFilter(doc.style, projectStyle)}
          hasFacecam={ctx.hasFacecam}
          locked={locked}
          sourceSize={sourceSize}
          outputCanvas={outputCanvas}
          dispatch={dispatch}
          preview={preview}
          commit={commit}
          onEditPeople={
            onOpenSplit ? () => onOpenSplit(selection.index, playheadStore?.get() ?? segment.start) : undefined
          }
          onEditNames={
            onOpenNames ? () => onOpenNames(selection.index, playheadStore?.get() ?? segment.start) : undefined
          }
        />
      );
    }
  }

  if (selection?.kind === "effect") {
    const zoom = doc.effects.find((e) => e.id === selection.id);
    if (zoom) {
      return (
        <ZoomProps
          key={selection.id}
          zoom={zoom}
          locked={locked}
          dispatch={dispatch}
          preview={preview}
          commit={commit}
          onSelect={onSelect}
        />
      );
    }
  }

  if (selection?.kind === "transition") {
    const segment = selection.index >= 1 ? doc.layout_segments[selection.index] : undefined;
    if (segment && segment.transition) {
      return (
        <TransitionProps
          key={`tr-${selection.index}`}
          index={selection.index}
          segment={segment}
          segments={doc.layout_segments}
          effects={doc.effects}
          locked={locked}
          dispatch={dispatch}
          preview={preview}
          commit={commit}
          onSelect={onSelect}
        />
      );
    }
  }

  if (selection?.kind === "sfx") {
    const sfx = doc.audio.sfx.find((s) => s.id === selection.id);
    if (sfx) {
      return (
        <SfxProps
          sfx={sfx}
          clipDuration={ctx.duration}
          locked={locked}
          dispatch={dispatch}
          preview={preview}
          commit={commit}
          onSelect={onSelect}
          sounds={sounds}
          editorAudio={editorAudio}
          audition={audition}
        />
      );
    }
  }

  if (selection?.kind === "music" && doc.audio.music) {
    return (
      <MusicProps
        music={doc.audio.music}
        musicVolume={doc.audio.music_volume}
        voiceVolume={doc.audio.voice_volume}
        quiet={quiet}
        onCopyMusic={onCopyMusic}
        clipDuration={ctx.duration}
        locked={locked}
        dispatch={dispatch}
        preview={preview}
        commit={commit}
        onSelect={onSelect}
        sounds={sounds}
        editorAudio={editorAudio}
      />
    );
  }

  if (selection?.kind === "nameLabel") {
    const openForLabel = onOpenNames
      ? () => {
          const at = playheadStore?.get() ?? 0;
          const idx = Math.max(0, doc.layout_segments.findIndex((s) => at >= s.start && at < s.end));
          if (idx < doc.layout_segments.length) onOpenNames(idx, at);
        }
      : undefined;
    return (
      <NameLabelProps
        doc={doc}
        locked={locked}
        dispatch={dispatch}
        preview={preview}
        commit={commit}
        onOpenNames={openForLabel}
      />
    );
  }

  if (selection?.kind === "logo") {
    return (
      <LogoProps
        doc={doc}
        locked={locked}
        dispatch={dispatch}
        preview={preview}
        commit={commit}
      />
    );
  }

  if (selection?.kind === "source") {
    return (
      <SourceLabelProps
        doc={doc}
        projectStyle={projectStyle}
        labelText={sourceLabelText}
        locked={locked}
        dispatch={dispatch}
        preview={preview}
        commit={commit}
      />
    );
  }

  return (
    <ClipProps
      clip={clip}
      doc={doc}
      ctx={ctx}
      locked={locked}
      trimPending={trimPending}
      sentences={sentences}
      sourceDuration={sourceDuration}
      projectMinSec={projectMinSec}
      projectMaxSec={projectMaxSec}
      trim={trim}
      onOpenStyle={onOpenStyle}
      dispatch={dispatch}
      preview={preview}
      commit={commit}
      voiceLoudnessError={voiceLoudnessError}
      onRetryVoiceLoudness={onRetryVoiceLoudness}
    />
  );
});
