import { memo } from "react";
import type { ClipPiece, ClipWithStyleOut } from "../../api/clips";
import type { TranscriptSentence } from "../../lib/clipPreview";
import type { DocContext, EditAction, EditDoc } from "../doc";
import type { PlayheadStore } from "../playheadStore";
import { lineCaptionLanguage } from "../captionLanguage";
import { readClipFilter } from "../colorFilter";
import type { Selection } from "../selection";
import type { TrimResult } from "../useEditorDoc";
import { ClipProps } from "./ClipProps";
import { HookProps } from "./HookProps";
import { LabelProps } from "./LabelProps";
import { LineProps } from "./LineProps";
import { LogoProps } from "./LogoProps";
import { OtherOverlayProps } from "./OtherOverlayProps";
import { PartProps } from "./PartProps";
import { ShapeProps } from "./ShapeProps";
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
  preview: (a: EditAction) => void;
  commit: () => void;
  trim: (pieces: ClipPiece[]) => Promise<TrimResult>;
  sentences: TranscriptSentence[];
  sourceDuration: number | null;
  projectMinSec?: number | null;
  projectMaxSec?: number | null;
  projectStyle?: Record<string, unknown>;
  onOpenStyle: () => void;
  playheadStore?: PlayheadStore;
  onSeek?: (t: number) => void;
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
  preview,
  commit,
  trim,
  sentences,
  sourceDuration,
  projectMinSec = null,
  projectMaxSec = null,
  projectStyle,
  onOpenStyle,
  playheadStore,
  onSeek,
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
          language={lineCaptionLanguage(line, doc.style, ctx)}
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
        <PartProps
          key={selection.index}
          index={selection.index}
          segment={segment}
          clipColorFilter={readClipFilter(doc.style, projectStyle)}
          hasFacecam={ctx.hasFacecam}
          locked={locked}
          dispatch={dispatch}
          preview={preview}
          commit={commit}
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
    />
  );
});
