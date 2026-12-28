import { useEffect, useId, useMemo, useRef, useState, type DragEvent, type FormEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import { ApiError } from "../api/client";
import {
  SYSTEM_KEYS,
  useAiProviders,
  usePauseRenderQueue,
  usePlatformLimits,
  useProfiles,
  useRenderQueue,
  useResumeRenderQueue,
  useSystemSettings,
  useUpdateAiProviders,
  useUpdatePlatformLimits,
  useUpdateSystemSettings,
  type AiProvidersResponse,
  type PlatformLimits,
  type SystemSettings,
} from "../api/system";
import { AppShell, fetchSystemHealth } from "../components/AppShell";
import { LoadingRule } from "../components/LoadingRule";
import { EditorialCheckbox } from "../components/EditorialCheckbox";
import { EditorialDropdown } from "../components/EditorialDropdown";
import { FRAME_MODE_OPTIONS } from "../lib/format";
import { LiquidButton } from "../components/LiquidButton";
import { StatusNotice } from "../components/StatusNotice";
import { StorageSection } from "../components/StorageSection";
import { StageRatesSection } from "../components/StageRatesSection";
import { useNotice } from "../components/notice/NoticeProvider";

type TaskKey = "moments" | "materials" | "translate";
type PlatformKey = "tiktok" | "reels" | "shorts";

interface SettingsDraft {
  moment_source: string;
  max_clips: string;
  content_type: string;
  cookies_browser: string;
  encode_threads: string;
  default_download_height: string;
  max_upload_gb: string;
  frame_mode: string;
  whisper_model: string;
}

interface RoutingDraft {
  moments: string[];
  materials: string[];
  translate: string[];
  paid_provider_enabled: boolean;
}

type PlatformLimitsDraft = {
  [K in PlatformKey]: {
    max_sec: string;
    estimated: boolean;
    note: string;
  };
};

const MOMENT_SOURCE_OPTIONS = [
  { value: "claude_manual", label: "Claude Manual (salin & tempel lokal)" },
  { value: "ollama", label: "Ollama Lokal" },
  { value: "api", label: "Rantai Penyedia AI (.env)" },
] as const;

const DOWNLOAD_HEIGHT_OPTIONS = [
  { value: "720", label: "720p" },
  { value: "1080", label: "1080p" },
  { value: "1440", label: "1440p" },
  { value: "2160", label: "2160p" },
] as const;

const WHISPER_MODEL_OPTIONS = [
  { value: "small", label: "Cepat (small), kurang akurat" },
  { value: "medium", label: "Sedang (medium)" },
  { value: "large-v3-turbo", label: "Akurat (large-v3-turbo), sekitar 1,1x durasi video" },
] as const;

const TASK_LABELS: Record<TaskKey, string> = {
  moments: "Deteksi Momen",
  materials: "Ringkasan & Materi",
  translate: "Terjemahan Subtitel",
};

const PLATFORM_LABELS: Record<PlatformKey, string> = {
  tiktok: "TikTok",
  reels: "Instagram Reels",
  shorts: "YouTube Shorts",
};

const PLATFORM_KEYS: PlatformKey[] = ["tiktok", "reels", "shorts"];
const TASK_KEYS: TaskKey[] = ["moments", "materials", "translate"];

function toSettingsDraft(data: SystemSettings): SettingsDraft {
  return {
    moment_source: data.moment_source ?? "claude_manual",
    max_clips: String(Number.isFinite(data.max_clips) ? data.max_clips : 5),
    content_type: data.content_type ?? "general",
    cookies_browser: data.cookies_browser ?? "",
    encode_threads: String(Number.isFinite(data.encode_threads) ? data.encode_threads : 4),
    default_download_height: String(
      Number.isFinite(data.default_download_height) ? data.default_download_height : 1080,
    ),
    max_upload_gb: String(
      Number.isFinite((data as { max_upload_gb?: number }).max_upload_gb)
        ? (data as { max_upload_gb: number }).max_upload_gb
        : 8,
    ),
    frame_mode: (data as { frame_mode?: string }).frame_mode ?? "auto",
    whisper_model: data.whisper_model ?? "large-v3-turbo",
  };
}

function toRoutingDraft(data: AiProvidersResponse): RoutingDraft {
  return {
    moments: data.routing.moments.filter((id) => id !== "groq"),
    materials: [...data.routing.materials],
    translate: [...data.routing.translate],
    paid_provider_enabled: Boolean(data.paid_provider_enabled),
  };
}

function toPlatformLimitsDraft(data: PlatformLimits): PlatformLimitsDraft {
  return {
    tiktok: {
      max_sec: String(data.tiktok.max_sec),
      estimated: data.tiktok.estimated,
      note: data.tiktok.note,
    },
    reels: {
      max_sec: String(data.reels.max_sec),
      estimated: data.reels.estimated,
      note: data.reels.note,
    },
    shorts: {
      max_sec: String(data.shorts.max_sec),
      estimated: data.shorts.estimated,
      note: data.shorts.note,
    },
  };
}

function parsePositiveInt(raw: string): number | null {
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) {
    return null;
  }
  const value = Number.parseInt(trimmed, 10);
  return Number.isFinite(value) && value >= 1 ? value : null;
}

function moveRoutingItem(list: string[], index: number, delta: -1 | 1): string[] {
  const targetIndex = index + delta;
  if (index < 0 || index >= list.length || targetIndex < 0 || targetIndex >= list.length) {
    return list;
  }
  if (list[index] === "ollama" || list[targetIndex] === "ollama") {
    return list;
  }
  const next = [...list];
  const current = next[index];
  next[index] = next[targetIndex];
  next[targetIndex] = current;
  return next;
}

function reorderRoutingItem(list: string[], fromIndex: number, toIndex: number): string[] {
  if (
    fromIndex < 0 ||
    fromIndex >= list.length ||
    toIndex < 0 ||
    toIndex >= list.length ||
    fromIndex === toIndex
  ) {
    return list;
  }
  if (list[fromIndex] === "ollama" || list[toIndex] === "ollama") {
    return list;
  }
  const next = [...list];
  const [moved] = next.splice(fromIndex, 1);
  next.splice(toIndex, 0, moved);
  return next;
}

function arraysEqual(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((item, index) => item === b[index]);
}

function extractErrorMessage(err: unknown): string {
  if (err instanceof ApiError && err.message.trim()) {
    return err.message;
  }
  if (err instanceof Error && err.message.trim()) {
    return err.message;
  }
  return "Gagal menyimpan pengaturan.";
}

/** Editorial Settings page (`/pengaturan`) for pipeline, AI provider routing, and platform duration limits. */
export function SettingsPage() {
  const formId = useId();
  const { pushNotice } = useNotice();
  const [saveError, setSaveError] = useState<string | null>(null);
  const saveErrorRef = useRef<HTMLDivElement | null>(null);
  const settingsQuery = useSystemSettings();
  const healthQuery = useQuery({
    queryKey: SYSTEM_KEYS.health,
    queryFn: ({ signal }) => fetchSystemHealth(signal),
    staleTime: 30_000,
  });
  const aiProvidersQuery = useAiProviders();
  const platformLimitsQuery = usePlatformLimits();
  const profilesQuery = useProfiles();
  const renderQueueQuery = useRenderQueue({ refetchInterval: 3000 });

  const updateSettingsMutation = useUpdateSystemSettings();
  const updateAiProvidersMutation = useUpdateAiProviders();
  const updatePlatformLimitsMutation = useUpdatePlatformLimits();
  const pauseQueueMutation = usePauseRenderQueue();
  const resumeQueueMutation = useResumeRenderQueue();

  const [settingsDraft, setSettingsDraft] = useState<SettingsDraft | null>(null);
  const [routingDraft, setRoutingDraft] = useState<RoutingDraft | null>(null);
  const [limitsDraft, setLimitsDraft] = useState<PlatformLimitsDraft | null>(null);

  const [settingsDirty, setSettingsDirty] = useState(false);
  const [routingDirty, setRoutingDirty] = useState(false);
  const [limitsDirty, setLimitsDirty] = useState(false);

  const [isSaving, setIsSaving] = useState(false);
  const [dragState, setDragState] = useState<{ task: TaskKey; index: number } | null>(null);
  const [dropTarget, setDropTarget] = useState<{ task: TaskKey; index: number } | null>(null);

  // The pause button sits far above the save row, so bring the failure to the user.
  useEffect(() => {
    if (saveError) saveErrorRef.current?.scrollIntoView?.({ block: "nearest" });
  }, [saveError]);

  useEffect(() => {
    if (settingsQuery.data && !settingsDirty) {
      setSettingsDraft(toSettingsDraft(settingsQuery.data));
    }
  }, [settingsQuery.data, settingsDirty]);

  useEffect(() => {
    if (aiProvidersQuery.data && !routingDirty) {
      setRoutingDraft(toRoutingDraft(aiProvidersQuery.data));
    }
  }, [aiProvidersQuery.data, routingDirty]);

  useEffect(() => {
    if (platformLimitsQuery.data && !limitsDirty) {
      setLimitsDraft(toPlatformLimitsDraft(platformLimitsQuery.data));
    }
  }, [platformLimitsQuery.data, limitsDirty]);

  const providerLabelMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const provider of aiProvidersQuery.data?.providers ?? []) {
      map.set(provider.id, provider.label);
    }
    return map;
  }, [aiProvidersQuery.data]);

  const contentTypeOptions = useMemo(() => {
    const entries = Object.values(profilesQuery.data ?? {});
    const options =
      entries.length > 0
        ? entries.map((profile) => ({
            value: profile.key,
            label: profile.label || profile.key,
          }))
        : [
            { value: "general", label: "Umum" },
            { value: "podcast", label: "Podcast" },
            { value: "gaming", label: "Gaming" },
            { value: "tutorial", label: "Tutorial" },
          ];
    if (
      settingsDraft?.content_type &&
      !options.some((opt) => opt.value === settingsDraft.content_type)
    ) {
      options.push({
        value: settingsDraft.content_type,
        label: settingsDraft.content_type,
      });
    }
    return options;
  }, [profilesQuery.data, settingsDraft?.content_type]);

  const isLoadingInitial =
    (settingsQuery.isLoading || aiProvidersQuery.isLoading || platformLimitsQuery.isLoading) &&
    (!settingsDraft || !routingDraft || !limitsDraft);

  const loadError =
    settingsQuery.error || aiProvidersQuery.error || platformLimitsQuery.error || null;

  const isQueuePaused = renderQueueQuery.data?.paused ?? false;
  const isQueueMutating = pauseQueueMutation.isPending || resumeQueueMutation.isPending;

  const handleToggleQueue = () => {
    setSaveError(null);
    if (isQueuePaused) {
      resumeQueueMutation.mutate(undefined, {
        onSuccess: () => void pushNotice({ message: "Antrean render dilanjutkan." }),
        onError: (err) => setSaveError(extractErrorMessage(err)),
      });
    } else {
      pauseQueueMutation.mutate(undefined, {
        onSuccess: () => void pushNotice({ message: "Antrean render dijeda sementara." }),
        onError: (err) => setSaveError(extractErrorMessage(err)),
      });
    }
  };

  const handleMoveProvider = (task: TaskKey, index: number, delta: -1 | 1) => {
    setRoutingDraft((prev) => {
      if (!prev) return prev;
      const updated = moveRoutingItem(prev[task], index, delta);
      if (arraysEqual(updated, prev[task])) {
        return prev;
      }
      setRoutingDirty(true);
      return {
        ...prev,
        [task]: updated,
      };
    });
  };

  const handleReorderProvider = (task: TaskKey, fromIndex: number, toIndex: number) => {
    setRoutingDraft((prev) => {
      if (!prev) return prev;
      const updated = reorderRoutingItem(prev[task], fromIndex, toIndex);
      if (arraysEqual(updated, prev[task])) {
        return prev;
      }
      setRoutingDirty(true);
      return {
        ...prev,
        [task]: updated,
      };
    });
  };

  const handleSaveLimitsOnly = async () => {
    if (!limitsDraft) return;
    setSaveError(null);
    const parsedLimits = {} as Record<
      PlatformKey,
      { max_sec: number; estimated: boolean; note: string }
    >;
    for (const key of PLATFORM_KEYS) {
      const parsedSec = parsePositiveInt(limitsDraft[key].max_sec);
      if (parsedSec === null) {
        setSaveError(`Batas detik ${PLATFORM_LABELS[key]} harus minimal 1 detik.`);
        return;
      }
      parsedLimits[key] = {
        max_sec: parsedSec,
        estimated: limitsDraft[key].estimated,
        note: limitsDraft[key].note,
      };
    }

    setIsSaving(true);
    try {
      const savedLimits = await updatePlatformLimitsMutation.mutateAsync({
        tiktok: parsedLimits.tiktok,
        reels: parsedLimits.reels,
        shorts: parsedLimits.shorts,
      });
      setLimitsDraft(toPlatformLimitsDraft(savedLimits));
      setLimitsDirty(false);
      pushNotice({ message: "Batas durasi platform tersimpan." });
    } catch (err) {
      setSaveError(extractErrorMessage(err));
    } finally {
      setIsSaving(false);
    }
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setSaveError(null);
    if (!settingsDraft || !routingDraft || !limitsDraft) {
      return;
    }

    const parsedMaxClips = parsePositiveInt(settingsDraft.max_clips);
    const parsedEncodeThreads = parsePositiveInt(settingsDraft.encode_threads);
    const parsedDefaultDownloadHeight = parsePositiveInt(settingsDraft.default_download_height);
    const parsedMaxUploadGb = parsePositiveInt(settingsDraft.max_upload_gb);

    if (
      parsedMaxClips === null ||
      parsedEncodeThreads === null ||
      parsedDefaultDownloadHeight === null ||
      parsedMaxUploadGb === null
    ) {
      setSaveError("Nilai numerik pengaturan pipeline harus minimal 1.");
      return;
    }

    const parsedLimits = {} as Record<
      PlatformKey,
      { max_sec: number; estimated: boolean; note: string }
    >;
    for (const key of PLATFORM_KEYS) {
      const parsedSec = parsePositiveInt(limitsDraft[key].max_sec);
      if (parsedSec === null) {
        setSaveError(`Batas detik ${PLATFORM_LABELS[key]} harus minimal 1 detik.`);
        return;
      }
      parsedLimits[key] = {
        max_sec: parsedSec,
        estimated: limitsDraft[key].estimated,
        note: limitsDraft[key].note,
      };
    }

    setIsSaving(true);
    try {
      if (settingsDirty) {
        const savedSettings = await updateSettingsMutation.mutateAsync({
          moment_source: settingsDraft.moment_source,
          max_clips: parsedMaxClips,
          content_type: settingsDraft.content_type,
          cookies_browser: settingsDraft.cookies_browser,
          encode_threads: parsedEncodeThreads,
          default_download_height: parsedDefaultDownloadHeight,
          max_upload_gb: parsedMaxUploadGb,
          frame_mode: settingsDraft.frame_mode,
          whisper_model: settingsDraft.whisper_model,
        });
        setSettingsDraft(toSettingsDraft(savedSettings));
        setSettingsDirty(false);
      }

      if (routingDirty) {
        const savedProviders = await updateAiProvidersMutation.mutateAsync({
          moments: routingDraft.moments,
          materials: routingDraft.materials,
          translate: routingDraft.translate,
          paid_provider_enabled: routingDraft.paid_provider_enabled,
        });
        setRoutingDraft(toRoutingDraft(savedProviders));
        setRoutingDirty(false);
      }

      if (limitsDirty) {
        const savedLimits = await updatePlatformLimitsMutation.mutateAsync({
          tiktok: parsedLimits.tiktok,
          reels: parsedLimits.reels,
          shorts: parsedLimits.shorts,
        });
        setLimitsDraft(toPlatformLimitsDraft(savedLimits));
        setLimitsDirty(false);
      }

      pushNotice({ message: "Pengaturan tersimpan." });
    } catch (err) {
      setSaveError(extractErrorMessage(err));
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <AppShell summary="Konfigurasi pipeline lokal, status penyedia AI di .env, dan batas durasi platform.">
      <header className="section-head">
        <div>
          <h1>Pengaturan</h1>
          <p className="section-deck">
            Konfigurasi pipeline lokal, rantai penyedia AI dari .env, dan batas durasi platform.
          </p>
        </div>
      </header>

      {isLoadingInitial ? (
        <LoadingRule label="Memuat konfigurasi sistem" />
      ) : loadError && (!settingsDraft || !routingDraft || !limitsDraft) ? (
        <StatusNotice
          title="Gagal memuat pengaturan"
          message={extractErrorMessage(loadError)}
          role="alert"
          action={
            <LiquidButton
              variant="outline"
              onClick={() => {
                void settingsQuery.refetch();
                void aiProvidersQuery.refetch();
                void platformLimitsQuery.refetch();
              }}
            >
              Coba muat ulang
            </LiquidButton>
          }
        />
      ) : settingsDraft && routingDraft && limitsDraft ? (
        <form className="settings-form" onSubmit={handleSubmit} noValidate>
          <section className="settings-section" aria-labelledby={`${formId}-pipeline-heading`}>
            <div className="settings-section-head">
              <div>
                <h2 id={`${formId}-pipeline-heading`}>Pengaturan Pipeline &amp; Antrean Render</h2>
                <p className="section-deck">
                  Parameter pemrosesan video lokal dan kendali cepat antrean render FFmpeg.
                </p>
              </div>
              <div className="settings-queue-box">
                <span className="caps">
                  {isQueuePaused ? "ANTREAN RENDER: DIJEDA" : "ANTREAN RENDER: AKTIF"}
                </span>
                <LiquidButton
                  variant="outline"
                  disabled={isQueueMutating}
                  onClick={handleToggleQueue}
                >
                  {isQueuePaused ? "Lanjutkan antrean render" : "Jeda antrean render"}
                </LiquidButton>
              </div>
            </div>

            <div className="form-grid">
              <div className="form-field">
                <label className="caps" htmlFor={`${formId}-moment-source`}>
                  Sumber deteksi momen
                </label>
                <EditorialDropdown
                  id={`${formId}-moment-source`}
                  ariaLabel="Sumber deteksi momen"
                  value={settingsDraft.moment_source}
                  options={[...MOMENT_SOURCE_OPTIONS]}
                  onChange={(nextValue) => {
                    setSettingsDirty(true);
                    setSettingsDraft((prev) =>
                      prev ? { ...prev, moment_source: nextValue } : prev,
                    );
                  }}
                />
              </div>

              <div className="form-field">
                <label className="caps" htmlFor={`${formId}-max-clips`}>
                  Maksimum klip per proyek
                </label>
                <input
                  id={`${formId}-max-clips`}
                  type="number"
                  min={1}
                  className="editorial-input tabular"
                  value={settingsDraft.max_clips}
                  onChange={(event) => {
                    setSettingsDirty(true);
                    setSettingsDraft((prev) =>
                      prev ? { ...prev, max_clips: event.target.value } : prev,
                    );
                  }}
                />
              </div>

              <div className="form-field">
                <label className="caps" htmlFor={`${formId}-content-type`}>
                  Jenis konten bawaan
                </label>
                <EditorialDropdown
                  id={`${formId}-content-type`}
                  ariaLabel="Jenis konten bawaan"
                  value={settingsDraft.content_type}
                  options={contentTypeOptions}
                  onChange={(nextValue) => {
                    setSettingsDirty(true);
                    setSettingsDraft((prev) =>
                      prev ? { ...prev, content_type: nextValue } : prev,
                    );
                  }}
                />
              </div>

              <div className="form-field">
                <label className="caps" htmlFor={`${formId}-cookies-browser`}>
                  Browser cookies yt-dlp
                </label>
                <input
                  id={`${formId}-cookies-browser`}
                  type="text"
                  className="editorial-input"
                  value={settingsDraft.cookies_browser}
                  onChange={(event) => {
                    setSettingsDirty(true);
                    setSettingsDraft((prev) =>
                      prev ? { ...prev, cookies_browser: event.target.value } : prev,
                    );
                  }}
                />
              </div>

              <div className="form-field">
                <label className="caps" htmlFor={`${formId}-encode-threads`}>
                  Thread encode FFmpeg
                </label>
                <input
                  id={`${formId}-encode-threads`}
                  type="number"
                  min={1}
                  className="editorial-input tabular"
                  value={settingsDraft.encode_threads}
                  onChange={(event) => {
                    setSettingsDirty(true);
                    setSettingsDraft((prev) =>
                      prev ? { ...prev, encode_threads: event.target.value } : prev,
                    );
                  }}
                />
              </div>

              <div className="form-field">
                <label className="caps" htmlFor={`${formId}-default-download-height`}>
                  Resolusi unduhan bawaan
                </label>
                <EditorialDropdown
                  id={`${formId}-default-download-height`}
                  name="default_download_height"
                  ariaLabel="Resolusi unduhan bawaan"
                  options={[...DOWNLOAD_HEIGHT_OPTIONS]}
                  value={settingsDraft.default_download_height}
                  onChange={(value) => {
                    setSettingsDirty(true);
                    setSettingsDraft((prev) =>
                      prev ? { ...prev, default_download_height: value } : prev,
                    );
                  }}
                />
                <p className="key-footnote">
                  Berlaku untuk video utuh dan potongan. Resolusi lebih tinggi membuat Fokus wajah lebih tajam, tetapi unduhan dan proses lebih lama.
                </p>
              </div>

              <div className="form-field">
                <label className="caps" htmlFor={`${formId}-max-upload-gb`}>
                  Batas ukuran unggahan (GB)
                </label>
                <input
                  id={`${formId}-max-upload-gb`}
                  type="number"
                  min={1}
                  max={100}
                  className="editorial-input tabular"
                  value={settingsDraft.max_upload_gb}
                  onChange={(event) => {
                    setSettingsDirty(true);
                    setSettingsDraft((prev) =>
                      prev ? { ...prev, max_upload_gb: event.target.value } : prev,
                    );
                  }}
                />
              </div>

              <div className="form-field">
                <label className="caps" htmlFor={`${formId}-frame-mode`}>
                  Bingkai bawaan
                </label>
                <EditorialDropdown
                  id={`${formId}-frame-mode`}
                  name="frame_mode"
                  ariaLabel="Bingkai bawaan"
                  value={settingsDraft.frame_mode}
                  options={FRAME_MODE_OPTIONS.map((opt) => ({
                    value: opt.value,
                    label: opt.label,
                  }))}
                  onChange={(value) => {
                    setSettingsDirty(true);
                    setSettingsDraft((prev) =>
                      prev ? { ...prev, frame_mode: value } : prev,
                    );
                  }}
                />
              </div>

              <div className="form-field">
                <label className="caps" htmlFor={`${formId}-whisper-model`}>
                  Model transkrip (Whisper)
                </label>
                <EditorialDropdown
                  id={`${formId}-whisper-model`}
                  name="whisper_model"
                  ariaLabel="Model transkrip (Whisper)"
                  value={settingsDraft.whisper_model}
                  options={WHISPER_MODEL_OPTIONS.map((opt) => ({
                    value: opt.value,
                    label: opt.label,
                  }))}
                  onChange={(value) => {
                    setSettingsDirty(true);
                    setSettingsDraft((prev) =>
                      prev ? { ...prev, whisper_model: value } : prev,
                    );
                  }}
                />
                {healthQuery.data && settingsQuery.data?.whisper_model === settingsDraft.whisper_model ? (
                  <p className="field-hint">
                    {healthQuery.data.whisper_model_cached
                      ? "Sudah diunduh"
                      : "Belum diunduh, sekitar 1,6 GB saat pertama dipakai"}
                  </p>
                ) : null}
                <p className="field-hint">Berlaku untuk project baru.</p>
              </div>
            </div>
          </section>

          <section className="settings-section" aria-labelledby={`${formId}-ai-heading`}>
            <div className="settings-section-head">
              <div>
                <h2 id={`${formId}-ai-heading`}>Penyedia AI &amp; Rantai Tugas</h2>
                <p className="section-deck">
                  Kunci API dikelola secara eksklusif di file .env backend. Atur urutan cadangan per
                  jenis tugas.
                </p>
              </div>
            </div>

            <div className="provider-list">
              {(aiProvidersQuery.data?.providers ?? []).map((provider) => (
                <div key={provider.id} className="provider-row">
                  <div className="provider-main">
                    <span className="provider-name">{provider.label}</span>
                    <span className="provider-model tabular">{provider.model}</span>
                  </div>
                  <div className="provider-meta">
                    <span className="caps">
                      {provider.configured ? "TERKONFIGURASI DI .ENV" : "BELUM DIATUR"}
                    </span>
                    <span className="provider-note">{provider.free_tier_note}</span>
                  </div>
                </div>
              ))}
            </div>

            <div className="routing-grid">
              {TASK_KEYS.map((taskKey) => {
                const chain = routingDraft[taskKey];
                return (
                  <section
                    key={taskKey}
                    className="routing-card"
                    aria-label={`Rantai tugas ${TASK_LABELS[taskKey]}`}
                  >
                    <h3 className="caps">{TASK_LABELS[taskKey]}</h3>
                    {taskKey === "moments" ? (
                      <p className="routing-hint">
                        Groq dikecualikan dari Deteksi Momen karena batas konteks ringkas.
                      </p>
                    ) : null}
                    <div className="routing-list">
                      {chain.map((providerId, index) => {
                        const isOllama = providerId === "ollama";
                        const label = providerLabelMap.get(providerId) ?? providerId;
                        const isDragging =
                          dragState?.task === taskKey && dragState.index === index;
                        const isDropTarget =
                          dropTarget?.task === taskKey &&
                          dropTarget.index === index &&
                          !isOllama &&
                          dragState?.index !== index;
                        return (
                          <div
                            key={`${taskKey}-${providerId}`}
                            draggable={!isOllama}
                            tabIndex={!isOllama ? 0 : undefined}
                            aria-label={
                              isOllama
                                ? `${label} (ujung rantai)`
                                : `${label}, seret atau tekan panah atas/bawah untuk mengubah urutan`
                            }
                            onKeyDown={(event) => {
                              if (isOllama) return;
                              if (event.key === "ArrowUp") {
                                event.preventDefault();
                                handleMoveProvider(taskKey, index, -1);
                              } else if (event.key === "ArrowDown") {
                                event.preventDefault();
                                handleMoveProvider(taskKey, index, 1);
                              }
                            }}
                            onDragStart={(event: DragEvent<HTMLDivElement>) => {
                              if (isOllama) {
                                event.preventDefault();
                                return;
                              }
                              event.dataTransfer.effectAllowed = "move";
                              event.dataTransfer.setData("text/plain", `${taskKey}:${index}`);
                              setDragState({ task: taskKey, index });
                            }}
                            onDragOver={(event: DragEvent<HTMLDivElement>) => {
                              if (
                                isOllama ||
                                !dragState ||
                                dragState.task !== taskKey ||
                                dragState.index === index
                              ) {
                                return;
                              }
                              event.preventDefault();
                              event.dataTransfer.dropEffect = "move";
                              setDropTarget({ task: taskKey, index });
                            }}
                            onDrop={(event: DragEvent<HTMLDivElement>) => {
                              event.preventDefault();
                              if (dragState && dragState.task === taskKey && !isOllama) {
                                handleReorderProvider(taskKey, dragState.index, index);
                              }
                              setDragState(null);
                              setDropTarget(null);
                            }}
                            onDragEnd={() => {
                              setDragState(null);
                              setDropTarget(null);
                            }}
                            className={`routing-row routing-item ${
                              isDragging ? "is-dragging" : ""
                            } ${isDropTarget ? "is-drop-target" : ""}`.trim()}
                          >
                            <span className="routing-provider routing-name-wrap">
                              {!isOllama ? (
                                <span className="routing-grip" aria-hidden="true">
                                  ⋮⋮
                                </span>
                              ) : null}
                              <span>
                                {label}
                                {isOllama ? " (ujung rantai)" : ""}
                              </span>
                            </span>
                          </div>
                        );
                      })}
                    </div>
                  </section>
                );
              })}
            </div>

            <EditorialCheckbox
              className="settings-paid-toggle"
              checked={routingDraft.paid_provider_enabled}
              label="Aktifkan penyedia berbayar opsional di ujung rantai (sebelum Ollama)"
              onChange={(checked) => {
                setRoutingDirty(true);
                setRoutingDraft((prev) =>
                  prev ? { ...prev, paid_provider_enabled: checked } : prev,
                );
              }}
            />
          </section>

          <section className="settings-section" aria-labelledby={`${formId}-limits-heading`}>
            <div className="settings-section-head">
              <div>
                <h2 id={`${formId}-limits-heading`}>Batas Durasi per Platform</h2>
                <p className="section-deck">
                  Batas durasi klip vertikal untuk penandaan peringatan pada halaman Siap Render dan
                  Selesai Render.
                </p>
              </div>
              <div className="limits-actions-bar">
                <LiquidButton
                  variant="outline"
                  disabled={isSaving || !limitsDirty}
                  onClick={() => void handleSaveLimitsOnly()}
                >
                  Simpan batas durasi
                </LiquidButton>
              </div>
            </div>

            <table className="limits-table">
              <thead>
                <tr>
                  <th scope="col" className="caps">Platform</th>
                  <th scope="col" className="caps">Batas Saat Ini</th>
                  <th scope="col" className="caps">Status</th>
                  <th scope="col" className="caps">Ubah Batas (detik)</th>
                  <th scope="col" className="caps">Verifikasi</th>
                </tr>
              </thead>
              <tbody>
                {PLATFORM_KEYS.map((platformKey) => {
                  const entry = limitsDraft[platformKey];
                  const savedEntry = platformLimitsQuery.data?.[platformKey];
                  const displayMaxSec = savedEntry?.max_sec ?? entry.max_sec;
                  return (
                    <tr key={platformKey}>
                      <td>
                        <div className="limits-platform">{PLATFORM_LABELS[platformKey]}</div>
                        {entry.note ? <div className="limits-note">{entry.note}</div> : null}
                      </td>
                      <td className="tabular limits-current">{displayMaxSec} detik</td>
                      <td className="caps">
                        {entry.estimated ? "perkiraan, cek ulang" : "terverifikasi"}
                      </td>
                      <td>
                        <input
                          type="number"
                          min={1}
                          aria-label={`Batas detik ${PLATFORM_LABELS[platformKey]}`}
                          className="editorial-input tabular limits-input"
                          value={entry.max_sec}
                          onWheel={(event) => event.currentTarget.blur()}
                          onChange={(event) => {
                            setLimitsDirty(true);
                            setLimitsDraft((prev) =>
                              prev
                                ? {
                                    ...prev,
                                    [platformKey]: {
                                      ...prev[platformKey],
                                      max_sec: event.target.value,
                                    },
                                  }
                                : prev,
                            );
                          }}
                        />
                      </td>
                      <td>
                        <EditorialCheckbox
                          checked={!entry.estimated}
                          label="Sudah diverifikasi"
                          onChange={(checked) => {
                            setLimitsDirty(true);
                            setLimitsDraft((prev) =>
                              prev
                                ? {
                                    ...prev,
                                    [platformKey]: {
                                      ...prev[platformKey],
                                      estimated: !checked,
                                    },
                                  }
                                : prev,
                            );
                          }}
                        />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </section>

          {saveError ? (
            <div ref={saveErrorRef}>
              <StatusNotice role="alert" title="GAGAL MENYIMPAN PENGATURAN" message={saveError} />
            </div>
          ) : null}

          <div className="settings-actions">
            <LiquidButton
              type="submit"
              variant="signal"
              className="settings-save-btn"
              disabled={isSaving}
            >
              {isSaving ? "Menyimpan..." : "Simpan pengaturan"}
            </LiquidButton>
          </div>
        </form>
      ) : null}

      <StorageSection />
      <StageRatesSection />
    </AppShell>
  );
}
