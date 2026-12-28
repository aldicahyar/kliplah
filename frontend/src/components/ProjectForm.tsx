import { useEffect, useId, useMemo, useRef, useState, type FormEvent } from "react";
import { ApiError } from "../api/client";
import {
  FOCUS_SOURCE_NOTE,
  useCreateProject,
  useProbeLocalFile,
  useProbeProject,
  useSuggestFocus,
  useTranslateFocus,
  useUploadProject,
} from "../api/projects";
import { useAiProviders, useHealth, useLanguages, useProfiles, useSystemSettings, useStyleTemplates } from "../api/system";
import { FRAME_MODE_OPTIONS, formatBytesMb, formatTimecode, parseRangePairs } from "../lib/format";
import { DEFAULT_CANVAS } from "../editor/canvas";
import { ClipAspectField } from "./ClipAspectField";
import { EditorialDropdown } from "./EditorialDropdown";
import { LocalProbePanel, ProbePanel } from "./ProbePanel";
import {
  RangeSuggestions,
  type ChapterSuggestion,
  type HeatmapSuggestion,
} from "./RangeSuggestions";
import { StatusNotice } from "./StatusNotice";

type SourceType = "youtube" | "upload";
type MomentSource = "ollama" | "claude_manual" | "api";

interface RangeRow {
  id: number;
  start: string;
  end: string;
}

const TRANSCRIPT_SOURCE_OPTIONS = [
  { value: "auto", label: "Otomatis (subtitel YouTube atau Whisper)" },
  { value: "whisper", label: "Transkrip lokal (Whisper)" },
  { value: "youtube_manual", label: "Subtitel manual YouTube" },
  { value: "youtube_auto", label: "Subtitel otomatis YouTube" },
] as const;

/** A local file has no YouTube subtitles: offer only what can work (Minor). */
const UPLOAD_TRANSCRIPT_SOURCE_OPTIONS = [
  { value: "auto", label: "Otomatis (Whisper)" },
  { value: "whisper", label: "Transkrip lokal (Whisper)" },
] as const;

function parseOptionalPositiveInt(raw: string, label: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) {
    return null;
  }
  if (!/^\d+$/.test(trimmed)) {
    throw new Error(`${label} harus berupa angka bulat minimal 1.`);
  }
  const value = Number.parseInt(trimmed, 10);
  if (!Number.isFinite(value) || value < 1) {
    throw new Error(`${label} harus berupa angka bulat minimal 1.`);
  }
  return value;
}

/** Editorial project creation form supporting YouTube URL (+ probe/ranges) and local video upload. */
export function ProjectForm() {
  const formId = useId();
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const nextRangeIdRef = useRef(1);

  const { data: health } = useHealth();
  const { data: aiProviders } = useAiProviders();
  const { data: profiles } = useProfiles();
  const { data: languagesData } = useLanguages();
  const { data: styleTemplates } = useStyleTemplates();
  const { data: appSettings } = useSystemSettings();

  const probeMutation = useProbeProject();
  const suggestFocusMutation = useSuggestFocus();
  const translateFocusMutation = useTranslateFocus();
  const localProbeMutation = useProbeLocalFile();
  const createMutation = useCreateProject();
  const uploadMutation = useUploadProject();

  const [sourceType, setSourceType] = useState<SourceType>("youtube");
  const [youtubeUrl, setYoutubeUrl] = useState("");
  const [probedUrl, setProbedUrl] = useState<string | null>(null);
  const [translatingUrl, setTranslatingUrl] = useState<string | null>(null);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [probedFileKey, setProbedFileKey] = useState<string | null>(null);
  const [rangeRows, setRangeRows] = useState<RangeRow[]>([]);
  const [focusPrompt, setFocusPrompt] = useState("");
  const [contentType, setContentType] = useState("general");
  const [targetLanguage, setTargetLanguage] = useState("id");
  const [sourceLanguage, setSourceLanguage] = useState("");
  const [transcriptSource, setTranscriptSource] = useState("auto");
  const [styleTemplateId, setStyleTemplateId] = useState("");
  const [templateTouched, setTemplateTouched] = useState(false);
  const [frameMode, setFrameMode] = useState("auto");
  const [frameModeTouched, setFrameModeTouched] = useState(false);
  const [clipAspect, setClipAspect] = useState(DEFAULT_CANVAS.id);
  const [downloadMaxHeight, setDownloadMaxHeight] = useState<number | null>(null);

  const [maxClipsRaw, setMaxClipsRaw] = useState("");
  const [minClipSecRaw, setMinClipSecRaw] = useState("");
  const [maxClipSecRaw, setMaxClipSecRaw] = useState("");
  const [momentSource, setMomentSource] = useState<MomentSource>("ollama");

  const [formError, setFormError] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);

  const defaultTemplateId = useMemo(
    () => styleTemplates?.find((tpl) => tpl.is_default)?.id ?? styleTemplates?.[0]?.id ?? "",
    [styleTemplates],
  );

  useEffect(() => {
    if (!templateTouched && !styleTemplateId && defaultTemplateId) {
      setStyleTemplateId(defaultTemplateId);
    }
  }, [defaultTemplateId, styleTemplateId, templateTouched]);

  useEffect(() => {
    if (!frameModeTouched && appSettings?.frame_mode) {
      setFrameMode(appSettings.frame_mode);
    }
  }, [appSettings, frameModeTouched]);

  const profileOptions = useMemo(() => {
    if (profiles && Object.keys(profiles).length > 0) {
      return Object.values(profiles);
    }
    return [{ key: "general", label: "Umum" }];
  }, [profiles]);

  const languageOptions = useMemo(() => {
    if (languagesData?.languages && languagesData.languages.length > 0) {
      return languagesData.languages;
    }
    return [
      { code: "id", name_id: "Indonesia" },
      { code: "en", name_id: "Inggris" },
    ];
  }, [languagesData]);

  const showOllamaWarning =
    momentSource === "ollama" && Boolean(health && (!health.ollama || !health.ollama_model));
  const showFfmpegWarning = Boolean(health && !health.ffmpeg);
  const showLibassNotice = Boolean(health && health.ffmpeg && !health.ffmpeg_has_libass);
  const showWhisperCacheNotice = Boolean(
    health &&
      !health.whisper_model_cached &&
      (transcriptSource === "auto" || transcriptSource === "whisper"),
  );

  const hasConfiguredExternalProvider = Boolean(
    aiProviders?.providers.some((provider) => provider.id !== "ollama" && provider.configured),
  );
  const showApiFallbackNotice =
    momentSource === "api" && Boolean(aiProviders) && !hasConfiguredExternalProvider;

  const isSubmitting = createMutation.isPending || uploadMutation.isPending;

  function addRangeRow() {
    const id = nextRangeIdRef.current;
    nextRangeIdRef.current += 1;
    setRangeRows((prev) => [...prev, { id, start: "", end: "" }]);
  }

  function updateRangeRow(id: number, field: "start" | "end", value: string) {
    setRangeRows((prev) => prev.map((row) => (row.id === id ? { ...row, [field]: value } : row)));
  }

  function removeRangeRow(id: number) {
    setRangeRows((prev) => prev.filter((row) => row.id !== id));
  }

  function resetFormAfterSuccess() {
    setYoutubeUrl("");
    setProbedUrl(null);
    setSelectedFile(null);
    setProbedFileKey(null);
    if (fileInputRef.current) {
      fileInputRef.current.value = "";
    }
    setRangeRows([]);
    setFocusPrompt("");
    setMaxClipsRaw("");
    setMinClipSecRaw("");
    setMaxClipSecRaw("");
    setTemplateTouched(false);
    setStyleTemplateId(defaultTemplateId);
    probeMutation.reset();
    localProbeMutation.reset();
  }

  function appendOrFillRange(startSec: number, endSec: number) {
    const start = formatTimecode(startSec);
    const end = formatTimecode(endSec);
    setRangeRows((prev) => {
      if (prev.some((r) => r.start.trim() === start && r.end.trim() === end)) {
        return prev;
      }
      if (prev.length === 1 && !prev[0].start.trim() && !prev[0].end.trim()) {
        return [{ ...prev[0], start, end }];
      }
      const id = nextRangeIdRef.current;
      nextRangeIdRef.current += 1;
      return [...prev, { id, start, end }];
    });
  }

  function handleSelectChapter(chapter: ChapterSuggestion) {
    appendOrFillRange(chapter.start, chapter.end);
    const title = chapter.title?.trim();
    if (title) {
      setFocusPrompt((prev) => {
        const trimmed = prev.trim();
        if (!trimmed) return title;
        if (trimmed.includes(title)) return prev;
        return `${trimmed}; ${title}`;
      });
    }
  }

  function handleSelectHeatmap(range: HeatmapSuggestion) {
    appendOrFillRange(range.start, range.end);
  }

  function handleSelectLocalFile(file: File | null) {
    setSelectedFile(file);
    setProbedFileKey(null);
    localProbeMutation.reset();
    if (!file) return;
    const key = `${file.name}:${file.size}:${file.lastModified}`;
    localProbeMutation.mutate(file, {
      onSuccess: () => setProbedFileKey(key),
    });
  }

  function handleProbe() {
    setFormError(null);
    setSuccessMessage(null);

    const trimmedUrl = youtubeUrl.trim();
    if (!trimmedUrl) {
      setFormError("Masukkan link YouTube terlebih dahulu sebelum mengecek video.");
      return;
    }

    try {
      const ranges = parseRangePairs(rangeRows);
      const maxClips = parseOptionalPositiveInt(maxClipsRaw, "Maksimal klip");

      setProbedUrl(null);
      setTranslatingUrl(null);
      setDownloadMaxHeight(null);
      suggestFocusMutation.reset();
      translateFocusMutation.reset();
      probeMutation.mutate(
        {
          url: trimmedUrl,
          ranges,
          source_language: sourceLanguage || null,
          target_language: targetLanguage,
          content_type: contentType,
          moment_source: momentSource,
          max_clips: maxClips,
        },
        {
          onSuccess: (data) => {
            setProbedUrl(trimmedUrl);
            const opts = (data as { resolution_options?: Array<{ height: number }> }).resolution_options ?? [];
            const defH = (data as { default_download_height?: number }).default_download_height ?? 1080;
            if (opts.length > 0) {
              const exact = opts.find((o) => o.height === defH);
              const below = [...opts].filter((o) => o.height <= defH).sort((a, b) => b.height - a.height)[0];
              setDownloadMaxHeight((exact ?? below ?? opts[0]).height);
            }
            suggestFocusMutation.mutate(
              {
                url: trimmedUrl,
                title: data.title,
                description: (data as { description?: string | null }).description ?? null,
                chapters: data.chapters,
                subtitles: data.subtitles,
                content_type: contentType,
                language: data.source_language_hint ?? null,
              },
              {
                onSuccess: (focusData) => {
                  if (focusData.needs_translation && focusData.language && focusData.suggestions.length > 0) {
                    setTranslatingUrl(trimmedUrl);
                    translateFocusMutation.mutate({
                      suggestions: focusData.suggestions,
                      language: focusData.language,
                    });
                  }
                },
              },
            );
          },
        },
      );
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "Input rentang waktu tidak valid.");
    }
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFormError(null);
    setSuccessMessage(null);

    try {
      const maxClips = parseOptionalPositiveInt(maxClipsRaw, "Maksimal klip");
      const minClipSec = parseOptionalPositiveInt(minClipSecRaw, "Durasi minimal klip");
      const maxClipSec = parseOptionalPositiveInt(maxClipSecRaw, "Durasi maksimal klip");

      if (minClipSec !== null && maxClipSec !== null && maxClipSec < minClipSec) {
        setFormError(
          "Durasi maksimal klip harus lebih besar atau sama dengan durasi minimal klip.",
        );
        return;
      }

      if (sourceType === "youtube") {
        const trimmedUrl = youtubeUrl.trim();
        if (!trimmedUrl) {
          setFormError("Masukkan link YouTube terlebih dahulu.");
          return;
        }

        const ranges = parseRangePairs(rangeRows);
        const matchedProbe = probeMutation.data && probedUrl === trimmedUrl ? probeMutation.data : null;

        await createMutation.mutateAsync({
          url: trimmedUrl,
          title: matchedProbe?.title ?? null,
          channel: matchedProbe?.channel ?? null,
          duration_sec: matchedProbe?.duration ?? null,
          content_type: contentType,
          ranges,
          focus_prompt: focusPrompt.trim() || null,
          source_language: sourceLanguage || null,
          target_language: targetLanguage,
          transcript_source: transcriptSource,
          moment_source: momentSource,
          max_clips: maxClips,
          min_clip_sec: minClipSec,
          max_clip_sec: maxClipSec,
          style_template_id: styleTemplateId || null,
          frame_mode: frameMode,
          clip_aspect: clipAspect,
          download_max_height: probedUrl === trimmedUrl ? downloadMaxHeight : null,
        });
      } else {
        if (!selectedFile) {
          setFormError("Pilih file video lokal terlebih dahulu.");
          return;
        }

        const ranges = parseRangePairs(rangeRows);
        const fileKey = `${selectedFile.name}:${selectedFile.size}:${selectedFile.lastModified}`;
        const matchedLocalProbe =
          localProbeMutation.data && probedFileKey === fileKey ? localProbeMutation.data : null;
        const uploadToken = (matchedLocalProbe as { upload_token?: string | null } | null)?.upload_token;

        const formData = new FormData();
        if (uploadToken) {
          formData.append("upload_token", uploadToken);
        } else {
          formData.append("file", selectedFile);
        }
        formData.append("content_type", contentType);
        if (ranges) {
          formData.append("ranges", JSON.stringify(ranges));
        }
        if (matchedLocalProbe?.title) {
          formData.append("title", matchedLocalProbe.title);
        }
        if (typeof matchedLocalProbe?.duration === "number") {
          formData.append("duration_sec", String(matchedLocalProbe.duration));
        }
        if (focusPrompt.trim()) {
          formData.append("focus_prompt", focusPrompt.trim());
        }
        if (sourceLanguage) {
          formData.append("source_language", sourceLanguage);
        }
        formData.append("target_language", targetLanguage);
        formData.append("transcript_source", transcriptSource);
        formData.append("moment_source", momentSource);
        formData.append("frame_mode", frameMode);
        formData.append("clip_aspect", clipAspect);
        if (maxClips !== null) {
          formData.append("max_clips", String(maxClips));
        }
        if (minClipSec !== null) {
          formData.append("min_clip_sec", String(minClipSec));
        }
        if (maxClipSec !== null) {
          formData.append("max_clip_sec", String(maxClipSec));
        }
        if (styleTemplateId) {
          formData.append("style_template_id", styleTemplateId);
        }

        try {
          await uploadMutation.mutateAsync(formData);
        } catch (uploadErr) {
          // The staged copy expired (or the server restarted): send the file itself instead of failing.
          if (!(uploadToken && uploadErr instanceof ApiError && uploadErr.code === "UPLOAD_TOKEN_INVALID")) {
            throw uploadErr;
          }
          formData.delete("upload_token");
          formData.append("file", selectedFile);
          await uploadMutation.mutateAsync(formData);
        }
      }

      resetFormAfterSuccess();
      setSuccessMessage("Project ditambahkan ke antrean.");
    } catch (err) {
      if (err instanceof ApiError) {
        setFormError(err.message);
      } else if (err instanceof Error) {
        setFormError(err.message);
      } else {
        setFormError("Terjadi kesalahan saat membuat project.");
      }
    }
  }

  const probeErrorMessage =
    probeMutation.isError && probeMutation.error
      ? probeMutation.error instanceof ApiError
        ? probeMutation.error.message
        : probeMutation.error instanceof Error
          ? probeMutation.error.message
          : "Gagal memeriksa informasi video."
      : null;

  return (
    <form className="project-form" onSubmit={(e) => void handleSubmit(e)} noValidate>
      <fieldset className="form-fieldset">
        <legend className="caps">SUMBER VIDEO</legend>
        <div className="form-radio-row">
          <label className="form-radio-label">
            <input
              type="radio"
              name={`${formId}-source-type`}
              value="youtube"
              checked={sourceType === "youtube"}
              onChange={() => {
                setSourceType("youtube");
                setFormError(null);
              }}
            />
            <span>Link YouTube</span>
          </label>
          <label className="form-radio-label">
            <input
              type="radio"
              name={`${formId}-source-type`}
              value="upload"
              checked={sourceType === "upload"}
              onChange={() => {
                setSourceType("upload");
                setFormError(null);
                if (transcriptSource.startsWith("youtube")) setTranscriptSource("auto");
              }}
            />
            <span>Unggah file lokal</span>
          </label>
        </div>
      </fieldset>

      {sourceType === "youtube" ? (
        <div className="form-block">
          <div className="form-url-row">
            <div className="form-field form-field-grow">
              <label htmlFor={`${formId}-youtube-url`} className="caps">
                URL YouTube
              </label>
              <input
                id={`${formId}-youtube-url`}
                type="url"
                className="editorial-input"
                placeholder="https://www.youtube.com/watch?v=..."
                value={youtubeUrl}
                onChange={(e) => setYoutubeUrl(e.target.value)}
              />
            </div>
            <button
              type="button"
              className="btn-outline"
              onClick={handleProbe}
              disabled={probeMutation.isPending}
            >
              {probeMutation.isPending ? "Memeriksa..." : "Cek video"}
            </button>
          </div>

          <ProbePanel
            data={probeMutation.data}
            isLoading={probeMutation.isPending}
            errorMessage={probeErrorMessage}
            selectedHeight={probedUrl === youtubeUrl.trim() ? downloadMaxHeight : null}
            onSelectHeight={setDownloadMaxHeight}
          />
        </div>
      ) : (
        <div className="form-block">
          <div className="form-field">
            <label htmlFor={`${formId}-local-file`} className="caps">
              File video lokal
            </label>
            <div className="file-picker-box">
              <input
                ref={fileInputRef}
                id={`${formId}-local-file`}
                type="file"
                accept="video/*,.mp4,.mkv,.mov,.webm"
                className="sr-only"
                tabIndex={-1}
                aria-hidden="true"
                onChange={(e) => handleSelectLocalFile(e.target.files?.[0] ?? null)}
              />
              <button
                type="button"
                className="btn-outline"
                onClick={() => fileInputRef.current?.click()}
              >
                Pilih file video
              </button>
              <span className="file-picker-name">
                {selectedFile
                  ? `${selectedFile.name} (${formatBytesMb(selectedFile.size)})`
                  : "Belum ada file dipilih (.mp4, .mkv, .mov, .webm)"}
              </span>
            </div>
          </div>

          <LocalProbePanel
            data={
              selectedFile &&
              probedFileKey === `${selectedFile.name}:${selectedFile.size}:${selectedFile.lastModified}`
                ? localProbeMutation.data
                : undefined
            }
            isLoading={localProbeMutation.isPending}
            errorMessage={
              localProbeMutation.error
                ? localProbeMutation.error instanceof ApiError
                  ? localProbeMutation.error.message
                  : "Gagal memeriksa file video lokal."
                : null
            }
            ramWarning={momentSource === "ollama" ? (localProbeMutation.data?.ram_warning ?? null) : null}
          />
        </div>
      )}

      <div className="form-block">
        <div className="form-ranges">
          <div className="form-ranges-head">
            <span className="caps">Rentang</span>
            <button type="button" className="btn-outline" onClick={addRangeRow}>
              + Tambah rentang
            </button>
          </div>
          {rangeRows.length === 0 ? (
            <p className="key-footnote">
              Opsional. Kosongkan untuk memproses seluruh durasi video (format HH:MM:SS).
            </p>
          ) : (
            <div className="form-ranges-list">
              {rangeRows.map((row, index) => (
                <div key={row.id} className="form-range-row">
                  <div className="form-field">
                    <label htmlFor={`${formId}-range-start-${row.id}`} className="caps">
                      Mulai {rangeRows.length > 1 ? index + 1 : ""}
                    </label>
                    <input
                      id={`${formId}-range-start-${row.id}`}
                      type="text"
                      className="editorial-input tabular"
                      placeholder="00:00:00"
                      value={row.start}
                      onChange={(e) => updateRangeRow(row.id, "start", e.target.value)}
                    />
                  </div>
                  <div className="form-field">
                    <label htmlFor={`${formId}-range-end-${row.id}`} className="caps">
                      Selesai {rangeRows.length > 1 ? index + 1 : ""}
                    </label>
                    <input
                      id={`${formId}-range-end-${row.id}`}
                      type="text"
                      className="editorial-input tabular"
                      placeholder="00:15:00"
                      value={row.end}
                      onChange={(e) => updateRangeRow(row.id, "end", e.target.value)}
                    />
                  </div>
                  <button
                    type="button"
                    className="link-act is-sub"
                    onClick={() => removeRangeRow(row.id)}
                  >
                    Hapus
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>

        <RangeSuggestions
          chapters={
            sourceType === "youtube"
              ? probedUrl === youtubeUrl.trim()
                ? ((probeMutation.data?.chapters as ChapterSuggestion[] | undefined) ?? [])
                : []
              : selectedFile &&
                  probedFileKey === `${selectedFile.name}:${selectedFile.size}:${selectedFile.lastModified}`
                ? ((localProbeMutation.data?.chapters as ChapterSuggestion[] | undefined) ?? [])
                : []
          }
          heatmapRanges={
            sourceType === "youtube" && probedUrl === youtubeUrl.trim()
              ? ((probeMutation.data?.heatmap_ranges as HeatmapSuggestion[] | undefined) ?? [])
              : []
          }
          onSelectChapter={handleSelectChapter}
          onSelectHeatmap={handleSelectHeatmap}
        />
      </div>

      <div className="form-field">
        <label htmlFor={`${formId}-focus-prompt`} className="caps">
          Cari apa?
        </label>
        <textarea
          id={`${formId}-focus-prompt`}
          rows={2}
          className="editorial-input"
          placeholder="Opsional. Contoh: kutipan soal strategi produk atau momen perdebatan utama."
          value={focusPrompt}
          onChange={(e) => setFocusPrompt(e.target.value)}
        />
        {sourceType === "youtube" && probedUrl === youtubeUrl.trim() && suggestFocusMutation.isPending ? (
          <p className="key-footnote">Menyiapkan saran dari transkrip...</p>
        ) : null}
        {sourceType === "youtube" && probedUrl === youtubeUrl.trim() && suggestFocusMutation.isError ? (
          <p className="key-footnote">Saran gagal disiapkan. Tekan Cek video untuk mencoba lagi.</p>
        ) : null}
        {sourceType === "youtube" &&
        probedUrl === youtubeUrl.trim() &&
        suggestFocusMutation.data &&
        (suggestFocusMutation.data.source === "kosong" || suggestFocusMutation.data.suggestions.length === 0) ? (
          <p className="key-footnote">Belum ada saran: video ini tidak punya transkrip, bab, atau deskripsi.</p>
        ) : null}
        {sourceType === "youtube" &&
        probedUrl === youtubeUrl.trim() &&
        suggestFocusMutation.data &&
        suggestFocusMutation.data.source !== "kosong" &&
        suggestFocusMutation.data.suggestions.length > 0 ? (
          (() => {
            const translationActive = translatingUrl === probedUrl;
            const translated = translationActive && translateFocusMutation.data?.translated === true;
            const displaySuggestions = translated
              ? translateFocusMutation.data!.suggestions
              : suggestFocusMutation.data.suggestions;
            const sourceNote =
              FOCUS_SOURCE_NOTE[suggestFocusMutation.data.source as Exclude<typeof suggestFocusMutation.data.source, "kosong">];
            let footnote = sourceNote;
            if (translationActive && translateFocusMutation.isPending) {
              footnote = "Menerjemahkan saran ke bahasa Indonesia...";
            } else if (translated) {
              footnote = `${sourceNote}; diterjemahkan AI`;
            } else if (
              translationActive &&
              ((translateFocusMutation.data && !translateFocusMutation.data.translated) || translateFocusMutation.isError)
            ) {
              footnote = "Belum diterjemahkan: AI tidak tersedia saat ini";
            }
            return (
              <div className="focus-suggestions" aria-label="Saran fokus pencarian">
                <div className="hook-options">
                  {displaySuggestions.map((item) => (
                    <button
                      key={item}
                      type="button"
                      className="hook-option"
                      onClick={() =>
                        setFocusPrompt((prev) => {
                          const trimmed = prev.trim();
                          if (!trimmed) return item;
                          return trimmed.includes(item) ? prev : `${trimmed}; ${item}`;
                        })
                      }
                    >
                      {item}
                    </button>
                  ))}
                </div>
                <span className="key-footnote">{footnote}</span>
              </div>
            );
          })()
        ) : null}
      </div>

      <div className="form-grid">
        <div className="form-field">
          <label htmlFor={`${formId}-content-type`} className="caps">
            Jenis konten
          </label>
          <EditorialDropdown
            id={`${formId}-content-type`}
            name="content_type"
            ariaLabel="Jenis konten"
            value={contentType}
            options={profileOptions.map((profile) => ({
              value: profile.key,
              label: profile.label,
            }))}
            onChange={setContentType}
          />
        </div>

        <div className="form-field">
          <label htmlFor={`${formId}-frame-mode`} className="caps">
            Bingkai
          </label>
          <EditorialDropdown
            id={`${formId}-frame-mode`}
            name="frame_mode"
            ariaLabel="Bingkai"
            value={frameMode}
            options={FRAME_MODE_OPTIONS.map((opt) => ({
              value: opt.value,
              label: opt.label,
            }))}
            onChange={(value) => {
              setFrameModeTouched(true);
              setFrameMode(value);
            }}
          />
        </div>

        <div className="form-field">
          <label htmlFor={`${formId}-target-language`} className="caps">
            Bahasa target
          </label>
          <EditorialDropdown
            id={`${formId}-target-language`}
            name="target_language"
            ariaLabel="Bahasa target"
            value={targetLanguage}
            options={languageOptions.map((lang) => ({
              value: lang.code,
              label: lang.name_id,
            }))}
            onChange={setTargetLanguage}
          />
        </div>

        <div className="form-field">
          <label htmlFor={`${formId}-source-language`} className="caps">
            Bahasa sumber
          </label>
          <EditorialDropdown
            id={`${formId}-source-language`}
            name="source_language"
            ariaLabel="Bahasa sumber"
            value={sourceLanguage}
            options={[
              { value: "", label: "Deteksi otomatis" },
              ...languageOptions.map((lang) => ({
                value: lang.code,
                label: lang.name_id,
              })),
            ]}
            onChange={setSourceLanguage}
          />
        </div>

        <div className="form-field">
          <label htmlFor={`${formId}-transcript-source`} className="caps">
            Sumber transkrip
          </label>
          <EditorialDropdown
            id={`${formId}-transcript-source`}
            name="transcript_source"
            ariaLabel="Sumber transkrip"
            value={transcriptSource}
            options={(sourceType === "upload" ? UPLOAD_TRANSCRIPT_SOURCE_OPTIONS : TRANSCRIPT_SOURCE_OPTIONS).map((option) => ({
              value: option.value,
              label: option.label,
            }))}
            onChange={setTranscriptSource}
          />
        </div>

        <div className="form-field">
          <label htmlFor={`${formId}-style-template`} className="caps">
            Template gaya
          </label>
          <EditorialDropdown
            id={`${formId}-style-template`}
            name="style_template_id"
            ariaLabel="Template gaya"
            value={styleTemplateId}
            options={[
              { value: "", label: "Default sistem" },
              ...(styleTemplates?.map((tpl) => ({
                value: tpl.id,
                label: `${tpl.name}${tpl.is_default ? " (Default)" : ""}`,
              })) ?? []),
            ]}
            onChange={(nextValue) => {
              setTemplateTouched(true);
              setStyleTemplateId(nextValue);
            }}
          />
        </div>
      </div>

      <ClipAspectField value={clipAspect} onChange={setClipAspect} disabled={isSubmitting} />

      <details className="form-advanced">
        <summary className="caps">Lanjutan</summary>
        <div className="form-advanced-body">
          <div className="form-grid">
            <div className="form-field">
              <label htmlFor={`${formId}-max-clips`} className="caps">
                Maksimal klip
              </label>
              <input
                id={`${formId}-max-clips`}
                type="number"
                min={1}
                className="editorial-input tabular"
                placeholder="Default sistem"
                value={maxClipsRaw}
                onChange={(e) => setMaxClipsRaw(e.target.value)}
              />
            </div>

            <div className="form-field">
              <label htmlFor={`${formId}-min-clip-sec`} className="caps">
                Durasi minimal klip (detik)
              </label>
              <input
                id={`${formId}-min-clip-sec`}
                type="number"
                min={1}
                className="editorial-input tabular"
                placeholder="Default profil"
                value={minClipSecRaw}
                onChange={(e) => setMinClipSecRaw(e.target.value)}
              />
            </div>

            <div className="form-field">
              <label htmlFor={`${formId}-max-clip-sec`} className="caps">
                Durasi maksimal klip (detik)
              </label>
              <input
                id={`${formId}-max-clip-sec`}
                type="number"
                min={1}
                className="editorial-input tabular"
                placeholder="Default profil"
                value={maxClipSecRaw}
                onChange={(e) => setMaxClipSecRaw(e.target.value)}
              />
            </div>
          </div>

          <fieldset className="form-fieldset">
            <legend className="caps">SUMBER MOMEN</legend>
            <div className="form-radio-col">
              <label className="form-radio-label">
                <input
                  type="radio"
                  name={`${formId}-moment-source`}
                  value="ollama"
                  checked={momentSource === "ollama"}
                  onChange={() => setMomentSource("ollama")}
                />
                <span>Ollama lokal</span>
              </label>
              <label className="form-radio-label">
                <input
                  type="radio"
                  name={`${formId}-moment-source`}
                  value="claude_manual"
                  checked={momentSource === "claude_manual"}
                  onChange={() => setMomentSource("claude_manual")}
                />
                <span>Claude manual (salin-tempel)</span>
              </label>
              <label className="form-radio-label">
                <input
                  type="radio"
                  name={`${formId}-moment-source`}
                  value="api"
                  checked={momentSource === "api"}
                  onChange={() => setMomentSource("api")}
                />
                <span>Penyedia API eksternal</span>
              </label>
            </div>
          </fieldset>
        </div>
      </details>

      {formError ? (
        <StatusNotice role="alert" title="GAGAL MEMBUAT PROJECT" message={formError} />
      ) : null}

      {successMessage ? (
        <StatusNotice role="status" title="PROJECT DITAMBAHKAN" message={successMessage} />
      ) : null}

      {showFfmpegWarning ? (
        <StatusNotice
          role="status"
          title="FFMPEG TIDAK DITEMUKAN"
          message="ffmpeg tidak ditemukan. Unduhan dan render akan gagal sampai ffmpeg terpasang."
        />
      ) : null}

      {showLibassNotice ? (
        <p className="key-footnote" role="status">
          ffmpeg tanpa libass: subtitle tidak bisa dibakar ke video.
        </p>
      ) : null}

      {showWhisperCacheNotice ? (
        <p className="key-footnote" role="status">
          {`Model transkrip ${health?.whisper_model ?? "Whisper"} belum terunduh; project pertama akan mengunduhnya lebih dulu.`}
        </p>
      ) : null}

      {showOllamaWarning ? (
        <StatusNotice
          role="status"
          title="OLLAMA BELUM SIAP"
          message="Layanan Ollama belum aktif atau model belum terunduh. Nyalakan Ollama terlebih dahulu atau pilih Claude manual di bagian Lanjutan. Anda tetap dapat mengirim jika ingin mengantrekan project."
        />
      ) : null}

      {showApiFallbackNotice ? (
        <StatusNotice
          role="status"
          title="CADANGAN LOKAL OLLAMA"
          message="Belum ada penyedia API eksternal terkonfigurasi di .env — sistem akan langsung memakai cadangan lokal Ollama."
        />
      ) : null}

      <div className="form-actions">
        <button type="submit" className="btn-signal" disabled={isSubmitting}>
          {isSubmitting ? "Memulai..." : "Mulai proses project"}
        </button>
      </div>
    </form>
  );
}
