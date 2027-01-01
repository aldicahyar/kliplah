import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import {
  fetchFrameSource,
  useFrameAt,
  useSaveFrame,
  type CropRect,
  type FrameBase,
} from "../../../api/cover";
import type { ClipPiece } from "../../../api/clips";
import { assetFileUrl, SYSTEM_KEYS, type AssetOut } from "../../../api/system";
import { frameTime, type CoverBase } from "../../cover/coverDoc";
import type { CanvasSize } from "../../cover/freeCrop";
import { useOpenRef } from "../useOpenRef";

export type DraftMode = "idle" | "player" | "own";
type DraftOrigin = "new-player" | "new-own" | "edit-frame" | "edit-asset";
type PendingAction = "frame" | "source" | null;

export interface PickedImageAsset {
  id: string;
  url: string;
  width?: number | null;
  height?: number | null;
}

export interface ActiveDraft {
  rev: number;
  mode: Exclude<DraftMode, "idle">;
  origin: DraftOrigin;
  base: CoverBase;
  sourceUrl: string;
  sourceSize: CanvasSize;
  initialCrop: CropRect;
  liveCrop: CropRect;
  saving: boolean;
  refetchPending: boolean;
  sourceFailed: boolean;
  error: string | null;
}

export interface UseFreeCropDraftArgs {
  clipId: string;
  current: CoverBase | null;
  pieces: ClipPiece[];
  playerTime: number;
  onPick: (base: CoverBase) => void;
  onShow: () => void;
  onDraftReady?: (base: CoverBase, crop: CropRect, isInitial: boolean) => void;
  onDraftReset?: () => void;
}

export const FULL_CROP: CropRect = { x0: 0, y0: 0, x1: 1, y1: 1 };
const CROP_MATCH_EPS = 0.0001;
const UNKNOWN_SIZE: CanvasSize = { width: 1, height: 1 };
const SOURCE_LOAD_ERROR = "Gambar tidak bisa dimuat. Periksa apakah berkas masih tersedia.";
const FRAME_PREP_ERROR = "Frame tidak bisa disiapkan. Coba lagi.";
const SAVE_FRAME_ERROR = "Area potong gagal disimpan. Coba lagi.";

export function sameCrop(a: CropRect | null | undefined, b: CropRect | null | undefined): boolean {
  if (a == null && b == null) return true;
  if (a == null || b == null) return false;
  return (
    Math.abs(a.x0 - b.x0) < CROP_MATCH_EPS &&
    Math.abs(a.y0 - b.y0) < CROP_MATCH_EPS &&
    Math.abs(a.x1 - b.x1) < CROP_MATCH_EPS &&
    Math.abs(a.y1 - b.y1) < CROP_MATCH_EPS
  );
}

function hasPositiveSize(width: number | null | undefined, height: number | null | undefined): width is number {
  return typeof width === "number" && typeof height === "number" && width > 0 && height > 0;
}

function sizeFromCache(queryClient: ReturnType<typeof useQueryClient>, assetId: string): CanvasSize {
  const lists = [
    queryClient.getQueryData<AssetOut[]>(SYSTEM_KEYS.imageAssets),
    queryClient.getQueryData<AssetOut[]>(SYSTEM_KEYS.imageAssetsAll),
  ];
  for (const list of lists) {
    const found = list?.find((item) => item.id === assetId);
    if (found && hasPositiveSize(found.width, found.height) && typeof found.height === "number") {
      return { width: found.width, height: found.height };
    }
  }
  return UNKNOWN_SIZE;
}

function withFreeCrop(base: CoverBase, crop: CropRect): CoverBase {
  if (base.kind === "frame") {
    return { ...base, crop, x: null, focus_y: null, zoom: 1 };
  }
  return { kind: "asset", asset_id: base.asset_id, crop, x: null, focus_y: null, zoom: 1 };
}

function errorMessage(err: unknown, fallback: string): string {
  return err instanceof Error && err.message ? err.message : fallback;
}

/** Shared draft controller for `Modal v5` free cropping across Sampul and Bumper. */
export function useFreeCropDraft({
  clipId,
  current,
  pieces,
  playerTime,
  onPick,
  onShow,
  onDraftReady,
  onDraftReset,
}: UseFreeCropDraftArgs) {
  const queryClient = useQueryClient();
  const openRef = useOpenRef();
  const frameAt = useFrameAt(clipId);
  const saveFrame = useSaveFrame(clipId);

  const [draft, setDraft] = useState<ActiveDraft | null>(null);
  const [pendingAction, setPendingAction] = useState<PendingAction>(null);
  const [playerError, setPlayerError] = useState<string | null>(null);
  const [sourceError, setSourceError] = useState<string | null>(null);

  const sessionRef = useRef(0);
  const revRef = useRef(0);
  const pendingActionRef = useRef<PendingAction>(null);
  const sourceAbortRef = useRef<AbortController | null>(null);
  const draftRef = useRef<ActiveDraft | null>(draft);
  const currentRef = useRef(current);
  const piecesRef = useRef(pieces);
  const playerTimeRef = useRef(playerTime);
  const onPickRef = useRef(onPick);
  const onShowRef = useRef(onShow);
  const onDraftReadyRef = useRef(onDraftReady);
  const onDraftResetRef = useRef(onDraftReset);

  draftRef.current = draft;
  currentRef.current = current;
  piecesRef.current = pieces;
  playerTimeRef.current = playerTime;
  onPickRef.current = onPick;
  onShowRef.current = onShow;
  onDraftReadyRef.current = onDraftReady;
  onDraftResetRef.current = onDraftReset;

  const abortSource = () => {
    sourceAbortRef.current?.abort();
    sourceAbortRef.current = null;
  };
  const updatePending = (next: PendingAction) => {
    pendingActionRef.current = next;
    setPendingAction(next);
  };

  useEffect(() => () => {
    sessionRef.current += 1;
    abortSource();
  }, []);

  const closeDraft = () => {
    draftRef.current = null;
    setDraft(null);
    onDraftResetRef.current?.();
  };

  const openDraft = (
    next: Omit<ActiveDraft, "rev" | "liveCrop" | "saving" | "refetchPending" | "sourceFailed" | "error">,
  ) => {
    revRef.current += 1;
    const opened: ActiveDraft = {
      ...next,
      rev: revRef.current,
      liveCrop: next.initialCrop,
      saving: false,
      refetchPending: false,
      sourceFailed: false,
      error: null,
    };
    draftRef.current = opened;
    setDraft(opened);
    onDraftReadyRef.current?.(opened.base, opened.initialCrop, true);
  };

  const openFromPlayer = () => {
    abortSource();
    const token = sessionRef.current + 1;
    sessionRef.current = token;
    setPlayerError(null);
    setSourceError(null);
    updatePending("frame");
    frameAt.mutate(playerTimeRef.current, {
      onSuccess: (res) => {
        if (!openRef.current || sessionRef.current !== token) return;
        updatePending(null);
        openDraft({
          mode: "player",
          origin: "new-player",
          base: res.base,
          sourceUrl: res.source_url,
          sourceSize: { width: res.source_w, height: res.source_h },
          initialCrop: res.base.crop ?? FULL_CROP,
        });
      },
      onError: (err) => {
        if (!openRef.current || sessionRef.current !== token) return;
        updatePending(null);
        setPlayerError(errorMessage(err, FRAME_PREP_ERROR));
      },
    });
  };

  const refetchPlayer = () => {
    const active = draftRef.current;
    if (!active || active.origin !== "new-player" || active.saving || active.refetchPending) return;
    const token = sessionRef.current + 1;
    sessionRef.current = token;
    setDraft((prev) => (prev ? { ...prev, refetchPending: true, error: null } : prev));
    frameAt.mutate(playerTimeRef.current, {
      onSuccess: (res) => {
        if (!openRef.current || sessionRef.current !== token) return;
        openDraft({
          mode: "player",
          origin: "new-player",
          base: res.base,
          sourceUrl: res.source_url,
          sourceSize: { width: res.source_w, height: res.source_h },
          initialCrop: res.base.crop ?? FULL_CROP,
        });
      },
      onError: (err) => {
        if (!openRef.current || sessionRef.current !== token) return;
        setDraft((prev) => (prev ? { ...prev, refetchPending: false, error: errorMessage(err, FRAME_PREP_ERROR) } : prev));
      },
    });
  };

  const openFromAsset = (asset: PickedImageAsset) => {
    // Do not clobber an active draft, in-flight frames/save, or pending frame/source fetch.
    if (!openRef.current || draftRef.current !== null || pendingActionRef.current !== null) return;
    abortSource();
    sessionRef.current += 1;
    updatePending(null);
    setPlayerError(null);
    setSourceError(null);
    const active = currentRef.current;
    const initialCrop =
      active?.kind === "asset" && active.asset_id === asset.id ? (active.crop ?? FULL_CROP) : FULL_CROP;
    const knownHeight = typeof asset.height === "number" ? asset.height : 0;
    const sourceSize = hasPositiveSize(asset.width, asset.height) && knownHeight > 0
      ? { width: asset.width, height: knownHeight }
      : sizeFromCache(queryClient, asset.id);
    openDraft({
      mode: "own",
      origin: "new-own",
      base: { kind: "asset", asset_id: asset.id, x: null, focus_y: null, zoom: 1, crop: initialCrop },
      sourceUrl: asset.url,
      sourceSize,
      initialCrop,
    });
  };

  const openFromExisting = (base: CoverBase) => {
    abortSource();
    const token = sessionRef.current + 1;
    sessionRef.current = token;
    setPlayerError(null);
    setSourceError(null);
    const initialCrop = base.crop ?? FULL_CROP;

    if (base.kind === "asset") {
      updatePending(null);
      openDraft({
        mode: "own",
        origin: "edit-asset",
        base,
        sourceUrl: assetFileUrl(base.asset_id),
        sourceSize: sizeFromCache(queryClient, base.asset_id),
        initialCrop,
      });
      return;
    }

    const controller = new AbortController();
    sourceAbortRef.current = controller;
    updatePending("source");
    void fetchFrameSource(clipId, base, controller.signal)
      .then((source) => {
        if (controller.signal.aborted || !openRef.current || sessionRef.current !== token) return;
        sourceAbortRef.current = null;
        updatePending(null);
        openDraft({
          mode: "player",
          origin: "edit-frame",
          base,
          sourceUrl: source.source_url,
          sourceSize: { width: source.source_w, height: source.source_h },
          initialCrop,
        });
      })
      .catch((err) => {
        if (controller.signal.aborted || !openRef.current || sessionRef.current !== token) return;
        sourceAbortRef.current = null;
        updatePending(null);
        setSourceError(errorMessage(err, FRAME_PREP_ERROR));
      });
  };

  const updateLiveCrop = (crop: CropRect) => {
    setDraft((prev) => {
      if (!prev) return prev;
      const next = { ...prev, liveCrop: crop };
      draftRef.current = next;
      return next;
    });
  };

  const commitLiveCrop = (crop: CropRect) => {
    const active = draftRef.current;
    if (!active) return;
    onDraftReadyRef.current?.(active.base, crop, false);
  };

  const updateSourceSize = (sourceSize: CanvasSize) => {
    setDraft((prev) => {
      if (!prev) return prev;
      if (prev.sourceSize.width === sourceSize.width && prev.sourceSize.height === sourceSize.height) {
        return prev;
      }
      const next = { ...prev, sourceSize };
      draftRef.current = next;
      return next;
    });
  };

  const handleSourceError = () => {
    setDraft((prev) => (prev ? { ...prev, sourceFailed: true, error: SOURCE_LOAD_ERROR } : prev));
  };

  const cancel = () => {
    if (draftRef.current?.saving) return;
    abortSource();
    sessionRef.current += 1;
    updatePending(null);
    closeDraft();
  };

  const save = (crop: CropRect) => {
    const active = draftRef.current;
    if (!active || active.saving || active.sourceFailed) return;
    const nextBase = withFreeCrop(active.base, crop);
    const isTrimmedFrame =
      active.origin === "edit-frame" &&
      active.base.kind === "frame" &&
      frameTime(active.base, piecesRef.current) === null;

    if (nextBase.kind === "asset" || isTrimmedFrame) {
      closeDraft();
      onPickRef.current(nextBase);
      onShowRef.current();
      return;
    }

    const token = sessionRef.current + 1;
    sessionRef.current = token;
    setDraft((prev) => (prev ? { ...prev, saving: true, error: null } : prev));
    const framePayload: FrameBase = nextBase;
    saveFrame.mutate(framePayload, {
      onSuccess: (saved) => {
        if (!openRef.current || sessionRef.current !== token) return;
        closeDraft();
        onPickRef.current(saved.base);
        onShowRef.current();
      },
      onError: (err) => {
        if (!openRef.current || sessionRef.current !== token) return;
        setDraft((prev) => (prev ? { ...prev, saving: false, error: errorMessage(err, SAVE_FRAME_ERROR) } : prev));
      },
    });
  };

  const draftMode: DraftMode = draft?.mode ?? "idle";
  return {
    draft,
    draftMode,
    isLocked: draftMode !== "idle" || pendingAction !== null,
    playerPending: pendingAction === "frame",
    playerError,
    sourcePending: pendingAction === "source",
    sourceError,
    openFromPlayer,
    refetchPlayer,
    openFromAsset,
    openFromExisting,
    updateLiveCrop,
    commitLiveCrop,
    updateSourceSize,
    handleSourceError,
    cancel,
    save,
  };
}
