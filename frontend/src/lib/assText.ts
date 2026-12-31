/** Same cleaning as `sanitize_ass_text` in backend/app/pipeline/subtitles.py, so widths match the video. */
export function sanitizeAssText(text: string): string {
  return text.replace(/[{}]/g, "").replace(/\\/g, "/").replace(/[\r\n]/g, " ");
}
