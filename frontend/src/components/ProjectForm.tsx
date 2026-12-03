import { useEffect, useId, useMemo, useRef, useState, type FormEvent } from "react";
import { ApiError } from "../api/client";
import { useCreateProject, useProbeProject, useUploadProject } from "../api/projects";
import { useAiProviders, useHealth, useLanguages, useProfiles, useStyleTemplates } from "../api/system";
import { parseRangePairs } from "../lib/format";
import { ProbePanel } from "./ProbePanel";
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

  const probeMutation = useProbeProject();
  const createMutation = useCreateProject();
  const uploadMutation = useUploadProject();

  const [sourceType, setSourceType] = useState<SourceType>("youtube");
  const [youtubeUrl, setYoutubeUrl] = useState("");
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [rangeRows, setRangeRows] = useState<RangeRow[]>([]);
  const [focusPrompt, setFocusPrompt] = useState("");
  const [contentType, setContentType] = useState("general");
  const [targetLanguage, setTargetLanguage] = useState("id");
  const [sourceLanguage, setSourceLanguage] = useState("");
  const [transcriptSource, setTranscriptSource] = useState("auto");
  const [styleTemplateId, setStyleTemplateId] = useState("");
  const [templateTouched, setTemplateTouched] = useState(false);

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
    setSelectedFile(null);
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

      probeMutation.mutate({
        url: trimmedUrl,
        ranges,
        source_language: sourceLanguage || null,
        target_language: targetLanguage,
        content_type: contentType,
        moment_source: momentSource,
        max_clips: maxClips,
      });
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

        await createMutation.mutateAsync({
          url: trimmedUrl,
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
        });
      } else {
        if (!selectedFile) {
          setFormError("Pilih file video lokal terlebih dahulu.");
          return;
        }

        const formData = new FormData();
        formData.append("file", selectedFile);
        formData.append("content_type", contentType);
        if (focusPrompt.trim()) {
          formData.append("focus_prompt", focusPrompt.trim());
        }
        if (sourceLanguage) {
          formData.append("source_language", sourceLanguage);
        }
        formData.append("target_language", targetLanguage);
        formData.append("transcript_source", transcriptSource);
        formData.append("moment_source", momentSource);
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

        await uploadMutation.mutateAsync(formData);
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
          />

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
        </div>
      ) : (
        <div className="form-block">
          <div className="form-field">
            <label htmlFor={`${formId}-local-file`} className="caps">
              File video lokal
            </label>
            <input
              ref={fileInputRef}
              id={`${formId}-local-file`}
              type="file"
              accept="video/*,.mp4,.mkv,.mov,.webm"
              className="editorial-input"
              onChange={(e) => setSelectedFile(e.target.files?.[0] ?? null)}
            />
          </div>
          <p className="key-footnote">Rentang waktu hanya untuk link YouTube.</p>
        </div>
      )}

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
      </div>

      <div className="form-grid">
        <div className="form-field">
          <label htmlFor={`${formId}-content-type`} className="caps">
            Jenis konten
          </label>
          <select
            id={`${formId}-content-type`}
            className="editorial-select"
            value={contentType}
            onChange={(e) => setContentType(e.target.value)}
          >
            {profileOptions.map((profile) => (
              <option key={profile.key} value={profile.key}>
                {profile.label}
              </option>
            ))}
          </select>
        </div>

        <div className="form-field">
          <label htmlFor={`${formId}-target-language`} className="caps">
            Bahasa target
          </label>
          <select
            id={`${formId}-target-language`}
            className="editorial-select"
            value={targetLanguage}
            onChange={(e) => setTargetLanguage(e.target.value)}
          >
            {languageOptions.map((lang) => (
              <option key={lang.code} value={lang.code}>
                {lang.name_id}
              </option>
            ))}
          </select>
        </div>

        <div className="form-field">
          <label htmlFor={`${formId}-source-language`} className="caps">
            Bahasa sumber
          </label>
          <select
            id={`${formId}-source-language`}
            className="editorial-select"
            value={sourceLanguage}
            onChange={(e) => setSourceLanguage(e.target.value)}
          >
            <option value="">Deteksi otomatis</option>
            {languageOptions.map((lang) => (
              <option key={lang.code} value={lang.code}>
                {lang.name_id}
              </option>
            ))}
          </select>
        </div>

        <div className="form-field">
          <label htmlFor={`${formId}-transcript-source`} className="caps">
            Sumber transkrip
          </label>
          <select
            id={`${formId}-transcript-source`}
            className="editorial-select"
            value={transcriptSource}
            onChange={(e) => setTranscriptSource(e.target.value)}
          >
            {TRANSCRIPT_SOURCE_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </div>

        <div className="form-field">
          <label htmlFor={`${formId}-style-template`} className="caps">
            Template gaya
          </label>
          <select
            id={`${formId}-style-template`}
            className="editorial-select"
            value={styleTemplateId}
            onChange={(e) => {
              setTemplateTouched(true);
              setStyleTemplateId(e.target.value);
            }}
          >
            <option value="">Default sistem</option>
            {styleTemplates?.map((tpl) => (
              <option key={tpl.id} value={tpl.id}>
                {tpl.name}
                {tpl.is_default ? " (Default)" : ""}
              </option>
            ))}
          </select>
        </div>
      </div>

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
