import { memo } from "react";
import type { SubtitleLine } from "../../api/clips";
import type { SourceInfo } from "../../api/projectSource";
import { lineCaptionLanguage } from "../captionLanguage";
import type { DocContext, EditAction, EditDoc } from "../doc";
import { isKeywordStyle, titleLanguage } from "../keyword/keywordDoc";
import type { KeywordStyleControls } from "../keyword/useKeywordStyle";
import type { Selection } from "../selection";
import type { SoundCatalog } from "../audio/soundCatalog";
import type { SoundAudition } from "../audio/useSoundAudition";
import type { EffectPreviewTarget } from "../effectPreview";
import { AudioLibrary } from "./AudioLibrary";
import { BumperLibrary, type BumperLink } from "./BumperLibrary";
import { CoverLibrary, type CoverLink } from "./CoverLibrary";
import { EffectLibrary } from "./EffectLibrary";
import { FilterLibrary } from "./FilterLibrary";
import { LayoutLibrary } from "./LayoutLibrary";
import { LibraryRail } from "./LibraryRail";
import { LogoLibrary } from "./LogoLibrary";
import { SourceLibrary } from "./SourceLibrary";
import { StyleLibrary } from "./StyleLibrary";
import { StickerLibrary } from "./StickerLibrary";
import { SubtitleScript } from "./SubtitleScript";
import { TextLibrary } from "./TextLibrary";

export type EditorCategory =
  | "teks"
  | "stiker"
  | "audio"
  | "efek"
  | "subtitel"
  | "logo"
  | "sumber"
  | "sampul"
  | "bumper"
  | "bingkai"
  | "filter"
  | "gaya";

export const EDITOR_CATEGORIES: ReadonlyArray<{ id: EditorCategory; label: string }> = [
  { id: "teks", label: "Teks" },
  { id: "stiker", label: "Stiker" },
  { id: "audio", label: "Audio" },
  { id: "efek", label: "Efek" },
  { id: "subtitel", label: "Subtitel" },
  { id: "logo", label: "Logo" },
  { id: "sumber", label: "Sumber" },
  { id: "sampul", label: "Sampul" },
  { id: "bumper", label: "Bumper" },
  { id: "bingkai", label: "Bingkai" },
  { id: "filter", label: "Filter" },
  { id: "gaya", label: "Gaya" },
];

export function parseEditorCategory(raw: string | null): EditorCategory {
  if (
    raw === "stiker" ||
    raw === "audio" ||
    raw === "efek" ||
    raw === "subtitel" ||
    raw === "logo" ||
    raw === "sumber" ||
    raw === "sampul" ||
    raw === "bumper" ||
    raw === "bingkai" ||
    raw === "filter" ||
    raw === "gaya"
  ) {
    return raw;
  }
  return "teks";
}

export interface EditorLibraryProps {
  category: EditorCategory;
  onCategory: (cat: EditorCategory) => void;
  clipId: string;
  /** Null for a compilation. */
  projectId: string | null;
  source: SourceInfo | null;
  doc: EditDoc;
  ctx: DocContext;
  locked: boolean;
  playerTime: number;
  playerPlaying?: boolean;
  selection: Selection;
  onSelect: (sel: Selection) => void;
  seek: (t: number) => void;
  dispatch: (action: EditAction) => void;
  keywords: KeywordStyleControls;
  preview: (action: EditAction) => void;
  commit: () => void;
  projectStyle: Record<string, unknown>;
  getFrameSource?: () => HTMLVideoElement | null;
  onShowOriginal?: (active: boolean) => void;
  onPreviewEffect?: (target: EffectPreviewTarget | null) => void;
  sounds?: SoundCatalog;
  audition?: SoundAudition;
  cover?: CoverLink;
  bumper?: BumperLink;
  onOpenSplit?: (index: number, playerTime: number) => void;
  onOpenNames?: (index: number, playerTime: number) => void;
}

function libraryPropsEqual(prev: EditorLibraryProps, next: EditorLibraryProps): boolean {
  if (
    prev.category !== next.category ||
    prev.onCategory !== next.onCategory ||
    prev.clipId !== next.clipId ||
    prev.projectId !== next.projectId ||
    prev.source !== next.source ||
    prev.locked !== next.locked ||
    prev.playerTime !== next.playerTime ||
    prev.playerPlaying !== next.playerPlaying ||
    prev.selection !== next.selection ||
    prev.onSelect !== next.onSelect ||
    prev.seek !== next.seek ||
    prev.dispatch !== next.dispatch ||
    prev.keywords !== next.keywords ||
    prev.preview !== next.preview ||
    prev.commit !== next.commit ||
    prev.projectStyle !== next.projectStyle ||
    prev.ctx !== next.ctx ||
    prev.getFrameSource !== next.getFrameSource ||
    prev.onShowOriginal !== next.onShowOriginal ||
    prev.onPreviewEffect !== next.onPreviewEffect ||
    prev.sounds !== next.sounds ||
    prev.audition !== next.audition ||
    prev.onOpenSplit !== next.onOpenSplit ||
    prev.onOpenNames !== next.onOpenNames
  ) {
    return false;
  }
  switch (next.category) {
    case "teks":
      return (
        prev.doc.style === next.doc.style &&
        prev.doc.hook_text === next.doc.hook_text &&
        prev.doc.hook_marks === next.doc.hook_marks &&
        prev.doc.aspect === next.doc.aspect &&
        prev.doc.subtitles === next.doc.subtitles &&
        prev.doc.layout_segments === next.doc.layout_segments
      );
    case "stiker":
      return prev.doc.overlays === next.doc.overlays;
    case "audio":
      return (
        prev.doc.audio === next.doc.audio &&
        prev.doc.hook_text === next.doc.hook_text &&
        prev.doc.subtitles === next.doc.subtitles &&
        prev.doc.style === next.doc.style
      );
    case "efek":
      return (
        prev.doc.effects === next.doc.effects &&
        prev.doc.layout_segments === next.doc.layout_segments
      );
    case "subtitel":
      return prev.doc.subtitles === next.doc.subtitles && prev.doc.style === next.doc.style;
    case "logo":
      return prev.doc.style === next.doc.style;
    case "sumber":
      return (
        prev.doc.style === next.doc.style &&
        prev.doc.source_label_on === next.doc.source_label_on &&
        prev.doc.source_credit_on === next.doc.source_credit_on &&
        prev.doc.bumpers === next.doc.bumpers
      );
    case "sampul":
      return (
        prev.cover === next.cover &&
        prev.doc.cover === next.doc.cover &&
        prev.doc.pieces === next.doc.pieces &&
        prev.doc.aspect === next.doc.aspect &&
        prev.doc.style === next.doc.style
      );
    case "bumper":
      return (
        prev.bumper === next.bumper &&
        prev.doc.bumpers === next.doc.bumpers &&
        prev.doc.pieces === next.doc.pieces &&
        prev.doc.aspect === next.doc.aspect &&
        prev.doc.style === next.doc.style &&
        prev.doc.source_label_on === next.doc.source_label_on
      );
    case "bingkai":
      return prev.doc.layout_segments === next.doc.layout_segments;
    case "filter":
      return prev.doc.style === next.doc.style && prev.doc.layout_segments === next.doc.layout_segments;
    case "gaya":
      return (
        prev.doc.style === next.doc.style &&
        prev.doc.hook_text === next.doc.hook_text &&
        prev.doc.hook_marks === next.doc.hook_marks &&
        prev.doc.subtitles === next.doc.subtitles
      );
  }
}

function sampleLineFor(doc: EditDoc, selection: Selection): SubtitleLine | null {
  const selected =
    selection?.kind === "line" ? doc.subtitles.find((l) => l.id === selection.id) : undefined;
  return selected ?? doc.subtitles[0] ?? null;
}

export const EditorLibrary = memo(function EditorLibrary({
  category,
  onCategory,
  clipId,
  projectId,
  source,
  doc,
  ctx,
  locked,
  playerTime,
  playerPlaying,
  selection,
  onSelect,
  seek,
  dispatch,
  keywords,
  preview,
  commit,
  projectStyle,
  getFrameSource,
  onShowOriginal = NOOP_BOOL,
  onPreviewEffect,
  sounds,
  audition,
  cover,
  bumper,
  onOpenSplit,
  onOpenNames,
}: EditorLibraryProps) {
  const sampleLine = sampleLineFor(doc, selection);
  return (
    <div className="editor-library-inner">
      <LibraryRail
        categories={EDITOR_CATEGORIES}
        activeCategory={category}
        onSelect={onCategory}
      />

      <div className="editor-library-body">
        {category === "teks" ? (
          <TextLibrary
            doc={doc}
            language={titleLanguage(doc, ctx)}
            locked={locked}
            playerTime={playerTime}
            dispatch={dispatch}
            onSelect={onSelect}
            onOpenNames={
              onOpenNames && doc.layout_segments.length > 0
                ? () => {
                    const atIdx =
                      selection?.kind === "part"
                        ? selection.index
                        : Math.max(
                            0,
                            doc.layout_segments.findIndex(
                              (s) => playerTime >= s.start && playerTime < s.end,
                            ),
                          );
                    onOpenNames(atIdx, playerTime);
                  }
                : undefined
            }
          />
        ) : category === "stiker" ? (
          <StickerLibrary
            doc={doc}
            locked={locked}
            playerTime={playerTime}
            dispatch={dispatch}
            onSelect={onSelect}
          />
        ) : category === "audio" && sounds && audition ? (
          <AudioLibrary
            doc={doc}
            ctx={ctx}
            locked={locked}
            playerTime={playerTime}
            dispatch={dispatch}
            onSelect={onSelect}
            sounds={sounds}
            audition={audition}
          />
        ) : category === "efek" ? (
          <EffectLibrary
            key={clipId}
            doc={doc}
            ctx={ctx}
            locked={locked}
            playerTime={playerTime}
            playerPlaying={playerPlaying}
            selection={selection}
            onSelect={onSelect}
            dispatch={dispatch}
            getFrameSource={getFrameSource}
            onPreviewEffect={onPreviewEffect}
          />
        ) : category === "subtitel" ? (
          <SubtitleScript
            subtitles={doc.subtitles}
            keywordMode={isKeywordStyle(doc.style)}
            ctx={ctx}
            locked={locked}
            playerTime={playerTime}
            playerPlaying={playerPlaying}
            selection={selection}
            onSelect={onSelect}
            seek={seek}
            dispatch={dispatch}
          />
        ) : category === "logo" ? (
          <LogoLibrary doc={doc} locked={locked} dispatch={dispatch} />
        ) : category === "sumber" ? (
          <SourceLibrary
            projectId={projectId}
            source={source}
            doc={doc}
            projectStyle={projectStyle}
            durationS={ctx.duration}
            locked={locked}
            dispatch={dispatch}
          />
        ) : category === "sampul" && cover ? (
          <CoverLibrary
            key={clipId}
            {...cover}
            clipId={clipId}
            projectId={projectId}
            doc={doc}
            projectStyle={projectStyle}
            locked={locked}
            playerTime={playerTime}
            dispatch={dispatch}
            preview={preview}
            commit={commit}
          />
        ) : category === "bumper" && bumper && sounds && audition ? (
          <BumperLibrary
            key={clipId}
            {...bumper}
            clipId={clipId}
            projectId={projectId}
            doc={doc}
            clipS={ctx.duration}
            projectStyle={projectStyle}
            locked={locked}
            playerTime={playerTime}
            playing={playerPlaying ?? false}
            sounds={sounds}
            audition={audition}
            dispatch={dispatch}
            preview={preview}
            commit={commit}
          />
        ) : category === "bingkai" ? (
          <LayoutLibrary
            doc={doc}
            ctx={ctx}
            locked={locked}
            playerTime={playerTime}
            selection={selection}
            dispatch={dispatch}
            onOpenSplit={onOpenSplit}
          />
        ) : category === "filter" ? (
          <FilterLibrary
            doc={doc}
            selection={selection}
            locked={locked}
            playerTime={playerTime}
            playerPlaying={playerPlaying}
            projectStyle={projectStyle}
            getFrameSource={getFrameSource}
            onShowOriginal={onShowOriginal}
            dispatch={dispatch}
            preview={preview}
            commit={commit}
          />
        ) : (
          <StyleLibrary
            keywords={keywords}
            clipId={clipId}
            doc={doc}
            ctx={ctx}
            sampleLine={sampleLine}
            language={lineCaptionLanguage(sampleLine, doc.style, ctx)}
            locked={locked}
            projectStyle={projectStyle}
            dispatch={dispatch}
            preview={preview}
            commit={commit}
          />
        )}
      </div>
    </div>
  );
}, libraryPropsEqual);

function NOOP_BOOL(): void {}
