# Progress

## V7

### Ringkasan per task

- **Task 1 — Modul `focus_topics`:**
  - Membuat `backend/app/services/focus_topics.py` dengan fungsi murni `focus_topics(words: Sequence[Word]) -> list[str]`, `lang_base(code: str | None) -> str | None`, serta konstanta `MAX_TOPICS = 6`, `SEGMENT_SEC = 300`, dan `NO_SPACE_LANGS = frozenset({"ja", "zh", "th", "lo", "km", "my"})`.
  - Membuat `backend/app/data/stopwords_focus.txt` berisi kata henti percakapan/penanda subtitel dari Lampiran A (di luar `stopwords_id.txt`) ditambah kata henti umum bahasa Inggris, dimuat sekali dengan `functools.cache`.
  - Tokenisasi memakai `str.isalpha()` agar aksara non-Latin (seperti Korea) tetap terbaca, dengan ambang panjang `>= 3` untuk ASCII dan `>= 2` untuk non-ASCII.

- **Task 2 — `suggest_focus` dari transkrip, tanpa AI:**
  - Mengganti `suggest_focus` di `backend/app/services/projects.py` agar mengunduh subtitel ke `tempfile.TemporaryDirectory()`, mengurai `.json3` dengan `parse_json3`, dan mengekstrak topik lewat `focus_topics` tanpa memanggil `OllamaClient`.
  - Menambahkan alur bahasa asing (subtitel manual `id`, lalu satu kali percobaan trek terjemahan YouTube `id`, lalu trek bahasa asli dengan `needs_translation: true`; bahasa tanpa spasi melewati transkrip).
  - Cadangan tanpa transkrip tetap memakai `_heuristic_focus_suggestions` dengan label `source` (`bab`, `deskripsi`, `judul`, `kosong`).
  - Menghapus `_fetch_sub_snippet`, `_SUB_TAG`, `_SUGGEST_FOCUS_SCHEMA`, serta 3 test Ollama lama di `backend/tests/api/test_api.py`; menyesuaikan 2 test heuristik deskripsi.
  - Memperbarui `SuggestFocusIn` (`language: str | None = None`) di `backend/app/api/routes_projects.py` dan `SuggestFocusOut` (`source`, `needs_translation`, `language`, tanpa `ai`) di `backend/app/api/schemas.py`.

- **Task 3 — Terjemahan frasa saran:**
  - Menambahkan `translate_focus_suggestions(suggestions, language, settings)` di `backend/app/services/projects.py` menggunakan `OllamaClient` (`timeout=SUGGEST_FOCUS_TIMEOUT_SEC`, `should_abort=lambda: False`, `oom_retry_delays=()`, `num_ctx=OOM_FALLBACK_NUM_CTX`), dengan fallback aman ke frasa asli (`translated: false`) jika terjadi error, JSON tidak valid, item kosong, atau jumlah tidak cocok.
  - Mendaftarkan `POST /api/projects/suggest-focus/translate` (`SuggestFocusTranslateIn`, `SuggestFocusTranslateOut`) di `backend/app/api/routes_projects.py` dan `backend/app/api/schemas.py`.

- **Task 4 — Frontend, keadaan saran dan terjemahan:**
  - Membuat ulang `frontend/src/api/schema.d.ts` menggunakan `npm run gen:api`.
  - Memperbarui `frontend/src/api/projects.ts` (`FocusSource`, `FOCUS_SOURCE_NOTE`, `SuggestFocusInput`, `SuggestFocusResult`, `useTranslateFocus`).
  - Memperbarui `frontend/src/components/ProjectForm.tsx` untuk mengirim `language: data.source_language_hint ?? null`, mereset `translateFocusMutation` dan `translatingUrl` saat `handleProbe`, memanggil terjemahan otomatis bila `needs_translation` bernilai `true`, mengabaikan hasil terjemahan basi setelah re-probe, menjaga isi textarea bila pengguna sudah mengklik saran asli, serta menampilkan seluruh catatan status/sumber sesuai spesifikasi.

- **Task 5 — Verifikasi akhir:**
  - Backend: `uv run pytest -q` -> `1218 passed, 19 deselected`.
  - Frontend: `npm test` -> `23 passed` file test (`251 passed` test), `npx tsc --noEmit` bersih, `npm run build` bersih.
  - `C:/Users/aldic/klipper-data` tidak disentuh dan tidak ada commit/push dilakukan.

### Daftar test baru dan yang disesuaikan

**Backend:**
- `backend/tests/services/test_focus_topics.py` (9 test): `test_focus_topics_spreads_over_segments`, `test_focus_topics_prefers_repeated_bigram_over_single_word`, `test_focus_topics_never_returns_stopwords`, `test_focus_topics_ignores_caption_markers`, `test_focus_topics_short_video_single_segment`, `test_focus_topics_caps_at_six_and_sorted_by_time`, `test_focus_topics_korean_bigram`, `test_focus_topics_empty`, `test_lang_base`.
- `backend/tests/api/test_suggest_focus.py` (19 test): 12 test `suggest_focus` (`test_auto_transcript_used_without_ai`, `test_manual_preferred_over_auto`, `test_language_hint_picks_matching_track`, `test_no_hint_uses_first_auto`, `test_download_error_falls_back_to_chapters`, `test_fallback_description_then_title`, `test_nothing_gives_kosong`, `test_english_video_never_tries_translation_track`, `test_foreign_uses_youtube_indonesian_track`, `test_foreign_falls_back_to_original_and_needs_translation`, `test_foreign_manual_indonesian_used_directly`, `test_no_space_language_skips_transcript`) dan 7 test `/translate` (`test_translate_ok`, `test_translate_failure_returns_original`, `test_translate_count_mismatch_returns_original`, `test_translate_invalid_json_returns_original`, `test_translate_oom_fails_fast`, `test_translate_rejects_empty_or_too_many`, `test_translate_timeout_is_sixty_seconds` pindahan dari `test_api.py`).
- `backend/tests/api/test_api.py`: menghapus 3 test Ollama `suggest-focus` lama dan menyesuaikan `test_suggest_focus_heuristic_uses_description_lines_without_chapters` serta `test_suggest_focus_heuristic_skips_promotional_description_lines`.

**Frontend:**
- `frontend/src/test/ProjectForm.test.tsx`: menyesuaikan test R-14 dan menambahkan 6 test baru (`shows empty-state note when suggest-focus returns kosong`, `shows error note when suggest-focus fails`, `translates foreign suggestions and replaces chips`, `keeps original chips when translation fails`, `does not change textarea when translation arrives after a click`, `stale translation is ignored after re-probe`).

### Hasil uji manual (browser di `http://localhost:5173`)

- **Video kasus (`https://www.youtube.com/watch?v=eyDOOq2EtBg`), Ollama aktif:**
  - Selesai dalam ~9,28 detik (< 15 detik).
  - Chip: `New york`, `Sign language`, `Unik nusantara`, `Mama gufron`, `Rumah sakit`, `Minyak tanah`.
  - Catatan: `Dari subtitel otomatis; ejaan bisa meleset`.
- **Video kasus (`https://www.youtube.com/watch?v=eyDOOq2EtBg`), Ollama dimatikan:**
  - Chip identik: `New york`, `Sign language`, `Unik nusantara`, `Mama gufron`, `Rumah sakit`, `Minyak tanah`.
  - Catatan: `Dari subtitel otomatis; ejaan bisa meleset`.
  - Catatan waktu: pada pengulangan ini, total waktu dari klik "Cek video" (gabungan `probe` + `suggest-focus` ke YouTube) tercatat 20,05 detik karena latensi jaringan YouTube/yt-dlp saat itu, tanpa pemanggilan Ollama.
- **Video berbahasa Korea (`https://www.youtube.com/watch?v=jx9oRENTF1s`), Ollama aktif:**
  - Chip terjemahan: `Sendiri`, `Ada waktu`, `Sehari-hari`, `Misalnya`, `Ingin ada`, `Dengan orang lain`.
  - Catatan: `Dari subtitel otomatis; ejaan bisa meleset; diterjemahkan AI`.
- **Video berbahasa Korea (`https://www.youtube.com/watch?v=jx9oRENTF1s`), Ollama dimatikan (trek YouTube `id` tidak tersedia):**
  - Chip asli tetap tampil: `혼자 있는`, `때가 있어요`, `하루 종일`, `예를 들어`, `있고 싶은`, `다른 사람과`.
  - Catatan: `Belum diterjemahkan: AI tidak tersedia saat ini`.

### Penyimpangan

- Tidak ada penyimpangan desain/perilaku dari spesifikasi maupun rencana. Penyesuaian kecil hanya pada `frontend/src/test/ProjectForm.test.tsx` untuk assertion `capturedSuggestBody` agar lolos type-checking ketat `tsc --noEmit` (karena penyempitan tipe `null` pada closure).

## V5

### Ringkasan per task

- **Task 1 — Pengaturan model Whisper, perkiraan RAM, dan waktu:**
  - Menambahkan `WHISPER_MODELS = ("small", "medium", "large-v3-turbo")` serta kunci `whisper_model` (bawaan `"large-v3-turbo"`, tanpa mengambil dari `.env`) dan validasinya di `backend/app/services/settings_store.py`.
  - Menambahkan `whisper_model` pada `SettingsOut` dan `HealthOut` di `backend/app/api/schemas.py`.
  - Memperbarui `backend/app/services/projects.py`: `whisper_factor(model)` (`small` 0.85, `medium` 1.0, `large-v3-turbo` 1.3), `probe` memakai `whisper_factor(app["whisper_model"])`, dan `create_project` menyalin `app["whisper_model"]` saat project dibuat.
  - Memperbarui `backend/app/services/memory.py`: `_WHISPER_RAM_GB["large-v3-turbo"] = 2.0`, serta parameter opsional `whisper_model` pada `required_ram_gb` dan `ram_warning`.
  - Memperbarui `GET /api/system/health` di `backend/app/api/routes_system.py` agar membaca `whisper_model` dari pengaturan aplikasi dan mengembalikannya bersama `whisper_model_cached`, `ram_required_gb`, dan `ram_warning`.

- **Task 2 — Opsi decode per model dan pengaman pengulangan:**
  - Menambahkan `decode_options`, `build_prompt`, `has_repetition_loop`, serta parameter `title` pada `FasterWhisperTranscriber` dan `prompt_tail` pada `Transcriber.transcribe_chunk` di `backend/app/providers/transcriber.py`.
  - Model besar (`medium`, `large*`) memakai `beam_size=2`, `condition_on_previous_text=True`, dan `initial_prompt` (judul maks 200 karakter + ekor maks 200 karakter); `small` tetap `beam_size=2`, `condition_on_previous_text=False`, tanpa prompt.
  - Menambahkan pengaman halusinasi: jika >= 3 segmen berturut-turut bernilai sama setelah dinormalisasi, potongan diulang sekali tanpa konteks dan tanpa prompt sambil mencatat `log.warning`.

- **Task 3 — Ekor teks antar-potongan dan judul sampai ke transcriber:**
  - Menambahkan `prompt_tail_from_words(words, max_chars=200)` di `backend/app/pipeline/transcribe.py` dan meneruskan ekor dari potongan sebelumnya (baik baru maupun dari checkpoint) ke `transcribe_chunk`.
  - Memperbarui `default_transcribe` dan `_call_transcribe` di `backend/app/worker/process.py` untuk meneruskan `title=self.project.title or self.meta.title`.
  - Memperbarui transcriber palsu di test agar menerima `prompt_tail` / `title` / `**kwargs`.

- **Task 4 — Aturan klip utuh (`complete_bounds`):**
  - Membuat `backend/app/data/connectives.json` (bahasa `id` dan `en`, `start_markers` dan `end_markers`) serta `backend/app/pipeline/completeness.py` (`complete_bounds` dan `span_candidate`).
  - Aturan mundur lalu maju, maksimal 3 kalimat per arah, tidak melewati `max_sec`, batas topik, maupun rentang sumber, melewati tanda kutip/kurung di awal/akhir, dan mengabaikan angka/kutipan atau bahasa tanpa kasus huruf untuk aturan huruf kecil.
  - Memanggil `complete_bounds` tepat sesudah `fit_duration`/`fit_to_ranges` dan sebelum `dedupe`/`select_top` di `analyze` dan `import_external` (`backend/app/pipeline/analyze.py`).

- **Task 5 — Prompt bahasan utuh dan versi checkpoint:**
  - Menambahkan 4 aturan klip utuh berbahasa Inggris (dengan contoh kata Indonesia `"Bahkan"`, `"Apalagi"`, `"Nah"`, `"Terus"`) pada `backend/prompts/find_moments.md` dan `backend/prompts/claude_manual.md`.
  - Menambahkan `FIND_MOMENTS_PROMPT_VERSION = 2` dan akhiran `_p2` pada `window_checkpoint_path` di `backend/app/pipeline/analyze.py`.

- **Task 6 — Pilihan model di halaman Pengaturan dan AppShell:**
  - Menambahkan pilihan `Model transkrip (Whisper)` dengan 3 opsi (`small`, `medium`, `large-v3-turbo`), status unduhan dari `/api/system/health`, dan catatan `"Berlaku untuk project baru."` di `frontend/src/pages/SettingsPage.tsx`.
  - Menampilkan `Model transkrip: <model>` di rail footer `frontend/src/components/AppShell.tsx`.
  - Memperbarui tipe dan invalidasi cache health di `frontend/src/api/schema.d.ts` dan `frontend/src/api/system.ts`.

- **Task 7 — Verifikasi akhir:**
  - Backend: `uv run pytest -q` -> `1191 passed, 19 deselected`.
  - Frontend: `npm test` -> `18 passed` file test (`207 passed` test), `npm run build` -> lulus tanpa error TypeScript atau Vite.
  - `C:/Users/aldic/klipper-data` tidak disentuh dan tidak ada migrasi/commit dilakukan.

### Daftar test baru

**Backend:**
- `backend/tests/services/test_settings_store.py`: `test_whisper_model_default_is_turbo_even_if_env_says_small`, `test_whisper_model_rejects_unknown`, `test_whisper_model_saved_value_wins`
- `backend/tests/services/test_projects.py`: `test_new_project_snapshots_app_setting_model`, `test_existing_project_keeps_its_model`, `test_whisper_factor_per_model`
- `backend/tests/services/test_memory.py`: `test_turbo_ram_estimate`, `test_required_ram_uses_given_model`
- `backend/tests/api/test_api.py`: `test_health_reports_cached_for_app_setting_model`
- `backend/tests/providers/test_transcriber.py`: `test_turbo_uses_context_and_prompt`, `test_medium_same_as_turbo`, `test_small_unchanged`, `test_build_prompt_variants`, `test_repetition_loop_detected`, `test_transcribe_chunk_passes_vad_words_and_options`, `test_loop_retries_once_without_context`
- `backend/tests/pipeline/test_transcribe.py`: `test_first_chunk_has_no_tail_next_chunk_gets_previous_tail`, `test_tail_comes_from_cached_chunk_on_resume`, `test_single_chunk_video_no_tail`, `test_prompt_tail_cut_on_word_boundary`
- `backend/tests/worker/test_process.py`: `test_process_passes_title_to_transcriber`
- `backend/tests/worker/test_process_ranges.py`: `test_ranges_first_chunk_of_each_range_has_no_tail`
- `backend/tests/pipeline/test_completeness.py`: `test_extends_back_from_lowercase_continuation`, `test_extends_back_from_bahkan_and_apalagi`, `test_extends_forward_to_tapi_payoff`, `test_extends_forward_after_question`, `test_respects_max_sec`, `test_stops_at_topic_boundary`, `test_stops_at_source_range_edge`, `test_at_most_three_sentences_each_side`, `test_complete_clip_unchanged`, `test_first_and_last_sentence_no_index_error`, `test_digit_or_quote_start_not_lowercase`
- `backend/tests/pipeline/test_analyze.py`: `test_analyze_applies_complete_bounds`, `test_import_external_applies_complete_bounds`, `test_find_moments_prompt_has_whole_topic_rules`, `test_window_checkpoint_name_has_prompt_version`
- `backend/tests/services/test_moments.py`: `test_claude_manual_prompt_has_whole_topic_rules`

**Frontend:**
- `frontend/src/test/SettingsPage.test.tsx`: `menampilkan pilihan model transkrip dengan tiga opsi`, `menyimpan whisper_model yang dipilih`, `menampilkan status belum diunduh`
- `frontend/src/test/AppShell.test.tsx`: `AppShell menampilkan model dari health`

### Penyimpangan dari rencana & alasannya

1. **`projects.create_project` dan `cli.py`:** Rencana hanya menyebut `projects.py:507` memakai `app["whisper_model"]`, tetapi `cli.py` memakai `_with_models(settings, args)` dan spesifikasi 5.1 mensyaratkan `.env` (dan `--whisper-model`) tetap dipakai oleh CLI. Oleh karena itu `create_project` diberi parameter opsional `whisper_model: str | None = None` dan `cli._create` meneruskan `settings.whisper_model`, sedangkan pemanggil API/web tetap memakai bawaan `app["whisper_model"]`.
2. **Panjang penanda di `connectives.json` / `completeness.py`:** Rencana menyebut penanda 1–2 kata, sedangkan spesifikasi 5.3 mencantumkan `"nah dari situ"` (3 kata). Pencocokan di `completeness.py` mendukung 1–3 kata pertama agar seluruh contoh spesifikasi tercakup.
3. **`frontend/src/api/schema.d.ts`:** Disunting manual mengikuti pola tipe yang ada untuk menambahkan `whisper_model?: string` pada `HealthOut` dan `SettingsOut` tanpa menjalankan generator OpenAPI terpisah.
4. **Penyesuaian assertion test lama:** Beberapa test lama yang mengasumsikan jumlah kunci settings (`8`), jumlah kunci health (`11`), bawaan `whisper_model` `"small"`, nama checkpoint jendela tanpa `_p2`, atau isi prompt/SHA-256 sebelum V5 diperbarui agar sesuai dengan kontrak baru V5.

## V6

### Ringkasan per task

- **Task 1 — Backend `restore` menerima klip `ready`:**
  - Memperbarui `_restore` di `backend/app/services/clips.py` agar menerima status `("rejected", "ready")` dan mengembalikannya ke `"proposed"`, dengan pesan galat baru: `"Hanya klip yang ditolak atau siap render yang bisa dikembalikan ke antrean (status: '...')."`
  - Status lain (`approved`, `rendering`, `rendered`, dll.) tetap ditolak dengan `INVALID_STATE` (409). Bulk `restore` otomatis mengikuti aturan baru.

- **Task 2 — `clipPreview` (durasi hook, posisi waktu keluaran) dan `playerPrefs`:**
  - Menambahkan `durationSec: number | "full"` ke `HookOverlayStyle` di `frontend/src/lib/clipPreview.ts` (urutan baca `hook.duration`: override klip, project, lalu bawaan `3`; nilai tidak valid jatuh ke `3`).
  - Menambahkan `hookVisibleAt` dan `locateOutputTime` (kebalikan `outputTimeAt`) di `frontend/src/lib/clipPreview.ts`.
  - Membuat `frontend/src/lib/playerPrefs.ts` (`PLAYER_PREFS_KEY = "kliplah.player.prefs"`, `PLAYBACK_RATES = [1, 1.5, 2]`, `readPlayerPrefs`, `writePlayerPrefs`) dengan validasi per field dan penanganan galat `localStorage`.

- **Task 3 — Pemutar (`ClipSourcePlayer`):**
  - Mengganti `playToggleSeq` dengan `playerCommand?: PlayerCommand | null` (`toggle`, `seekBy`, `toggleLoop`) di `ClipSourcePlayer.tsx`, `ClipEntry.tsx`, dan `ReviewQueuePage.tsx`.
  - Menambahkan lompat 5 detik lintas bagian, tombol dan mode putar berulang (`Ulang`, `aria-pressed`), grup tombol kecepatan (`1x`, `1,5x`, `2x`) yang diterapkan ulang saat `src` berganti, kontrol volume & bisu yang disimpan ke `playerPrefs`, waktu keluaran `mm:ss / mm:ss`, serta tampilan overlay hook sesuai `durationSec` dan catatan durasi hook.

- **Task 4 — Data pintasan dan panel `?`:**
  - Membuat `frontend/src/lib/reviewShortcuts.ts` (`REVIEW_SHORTCUT_GROUPS`, `REVIEW_FOOTNOTE_ITEMS`, `reviewFootnote()`).
  - Membuat `frontend/src/components/ShortcutHelp.tsx` (`role="dialog"`, `<kbd>` bergaris tipis, pemindahan fokus masuk/keluar) dan gayanya di `frontend/src/styles/global.css`.

- **Task 5 — Hook `useReviewUndo`:**
  - Membuat `frontend/src/lib/useReviewUndo.ts` (`EXIT_MS = 180`, `UNDO_MS = 6000`, `describeDecision`, `useReviewUndo`) untuk menjaga salinan entri keluar selama 180 ms (atau langsung sembunyi pada `reducedMotion`), mengabaikan keputusan ganda pada id yang sedang keluar, mengembalikan entri saat gagal, dan membatalkan keputusan dalam jendela 6 detik.

- **Task 6 — `UndoBar` dan `BulkActionBar`:**
  - Membuat `frontend/src/components/UndoBar.tsx` (`role="status"`, `aria-live="polite"`, garis hitung mundur `.undo-countdown` linear 6 detik, tombol `"Batalkan (Z)"`) dan `frontend/src/components/BulkActionBar.tsx` (`role="region"`, `"{n} dipilih"`, `"Setuju"`, `"Tolak"`, `"Batal pilih"`).
  - Menambahkan gaya `.review-dock` lengket di bawah kolom isi dan mematikan animasi di `@media (prefers-reduced-motion: reduce)` di `frontend/src/styles/global.css`.

- **Task 7 — Integrasi di `ReviewQueuePage`:**
  - Menghubungkan `useReviewUndo`, `UndoBar`, `BulkActionBar`, `ShortcutHelp`, `leaving` pada `ClipEntry`, `scrollIntoView` pada perubahan fokus non-mouse, penutupan pratinjau lama saat fokus pindah, serta pintasan `?`, `Esc`, panah kiri/kanan, dan `L`.
  - Menghapus tombol `"Setuju terpilih"` di kepala halaman dan memperbarui catatan kaki dengan `reviewFootnote()`.

### Daftar test baru

**Backend:**
- `backend/tests/services/test_clips.py`: `test_restore_returns_ready_clip_to_proposed`

**Frontend:**
- `frontend/src/test/clipPreview.test.ts`: `reads hook duration from clip override, then project, else 3`, `shows the hook only before its duration`, `maps output time back to a piece and local time`
- `frontend/src/test/playerPrefs.test.ts`: `returns defaults for missing, broken or out-of-range values`, `round-trips saved prefs`, `does not throw when storage throws`
- `frontend/src/test/ClipSourcePlayer.test.tsx`: `seekBy +5 moves within and across pieces`, `seekBy -5 clamps at the clip start`, `toggleLoop restarts at the end instead of ending`, `applies and remembers rate and volume`, `hides the hook overlay after its duration`, `shows output time`
- `frontend/src/test/ShortcutHelp.test.tsx`: `formats reviewFootnote identically to the spec`, `renders every group and key from REVIEW_SHORTCUT_GROUPS`, `moves focus in and back`, `Tutup calls onClose`
- `frontend/src/test/useReviewUndo.test.tsx`: `hides a decided clip, keeps its snapshot in place during EXIT_MS`, `reducedMotion hides at once`, `ignores a second decide on a leaving id`, `failed send brings the clip back`, `partial bulk`, `undo restores within UNDO_MS and not after`, `undo clears hidden ids so the clip shows again after refetch`, `describeDecision formats all 4 variants and truncates at 60 chars`
- `frontend/src/test/ReviewBars.test.tsx`: `renders UndoBar with status role, countdown duration, and calls onUndo`, `renders BulkActionBar with region role, count, and action callbacks`
- `frontend/src/test/ReviewQueuePage.test.tsx`: `A hides the entry, focuses the next and shows the undo bar`, `Z within 6 s restores; after 6 s it does nothing`, `deciding the last entry focuses the previous one; empty list still offers undo`, `failed decision brings the entry back with an error`, `bulk bar approves, rejects and clears; partial failure keeps failed clip`, `? opens the shortcut panel and blocks other shortcuts`, `arrow keys seek only when the focused clip's preview is open`, `moving focus closes the old preview`, `reduced motion removes the entry without waiting`

### Penyimpangan dari rencana & alasannya

1. **`Ctrl+K` di `REVIEW_SHORTCUT_GROUPS` (`reviewShortcuts.ts`):** Rencana meminta memeriksa `SearchMorph.tsx` dan mencantumkan `Ctrl+K` hanya bila ada di kode. Karena `SearchMorph.tsx` menangani `(event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k"`, pintasan `Ctrl+K` dicantumkan bersama `/` pada kelompok `"Umum"`.
2. **`isBulk` pada `restore` di `useReviewUndo.ts`:** Ketika keputusan massal hanya berhasil pada 1 id (kasus gagal sebagian), `restore` harus tetap memanggil `POST /api/clips/bulk` dengan `action: "restore"` sesuai spesifikasi 5.2, bukan endpoint tunggal `/restore`. Untuk membedakannya tanpa mengubah test tunggal yang mengharapkan `restore(["b"])`, `LastDecision` menyimpan `bulk?: boolean` dan `useReviewUndo` meneruskan argumen kedua `true` hanya untuk keputusan massal.
3. **Penyesuaian test lama di `ReviewQueuePage.test.tsx`:** Test `"Setuju terpilih"` disesuaikan ke tombol `"Setuju"` pada `BulkActionBar`, dan asersi `container.querySelectorAll(".btn-signal")` pada test render awal diubah dari `1` ke `0` karena tombol `"Setuju terpilih"` di kepala halaman telah dihapus sesuai spesifikasi.

## V9 — Judul Tab Berprogres & Estimasi dari Riwayat (Cek Manual Task 8 Step 3)

- **Backend & Frontend:** Backend lama pada port 8000 dihentikan lalu dijalankan ulang via `cd backend; uv run python scripts/dev.py` bersama `cd frontend; npm run dev` (port 5173).
- **Pengaturan (`/pengaturan`):** Bagian `Durasi per Tahap` tampil dengan angka riwayat dari `C:/Users/aldic/klipper-data`: `Unduh & siapkan` (`~4 dtk/menit · 5 proj` utuh, `~39 dtk/menit · 3 proj` potongan), `Transkripsi small` (`~28 dtk/menit · 3 proj` utuh, `~39 dtk/menit · 3 proj` potongan), `Transkripsi large-v3-turbo` (`~78 dtk/menit · rumus`), `Momen (Ollama)` (`~84 dtk/menit · 5 proj` utuh, `~337 dtk/menit · 3 proj` potongan), `Siapkan klip` (`~27 dtk/menit · 5 proj` utuh, `~33 dtk/menit · 3 proj` potongan), perkiraan total 30 menit `~96 menit (utuh)`, dan sakelar pemberitahuan dalam keadaan mati.
- **Cek Video (`/`):** Probe tautan YouTube (`https://www.youtube.com/watch?v=pw83vg3mW-4`) menampilkan `ESTIMASI PROSES`: `63 menit · 2.9 GB` dengan baris asal perkiraan `Dari riwayat 5 project`.
- **Langkah 4–5 (judul tab saat pemrosesan & pemberitahuan selesai di tab tersembunyi):** Tidak dijalankan pada project nyata agar tidak memicu unduhan/pemrosesan baru maupun mengubah `C:/Users/aldic/klipper-data`; perilaku transisi judul tab, pembatalan saat terlihat, dan pemberitahuan browser terverifikasi lewat tes otomatis `ActivityObserver.test.tsx` dan `StageRatesSection.test.tsx`.

