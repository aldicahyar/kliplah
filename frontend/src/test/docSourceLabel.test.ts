import { describe, expect, it } from "vitest";
import type { ClipWithStyleOut } from "../api/clips";
import { DEFAULT_AUDIO } from "../editor/audio/clipAudio";
import { diffDocToPatch, docFromClip, reduceDoc, type DocContext, type EditAction, type EditDoc } from "../editor/doc";

const CTX: DocContext = { duration: 12, language: "id", boundaries: [], hasFacecam: false, autoLayout: null };

const DOC: EditDoc = {
  aspect: "9:16",
  pieces: [{ project_id: "p", start: 0, end: 12 }],
  hook_text: "",
  hook_marks: [],
  subtitles: [],
  overlays: [],
  layout_segments: [],
  effects: [],
  audio: DEFAULT_AUDIO,
  source_label_on: false,
  source_credit_on: false,
  cover: null,
  bumpers: null,
  style: { font_family: "Anton", source_label: { color: "#FFFFFF", x: 0.2, y: 0.3, box: { radius: 12, padding: 18 } } },
};

const reduce = (action: EditAction, doc = DOC) => reduceDoc(doc, action, CTX);

describe("source label in the edit document", () => {
  it("reads both switches from the clip", () => {
    const clip = { source_label_on: true, source_credit_on: false } as ClipWithStyleOut;
    expect(docFromClip(clip)).toMatchObject({ source_label_on: true, source_credit_on: false });
  });

  it("sends only the switch that changed", () => {
    const next = reduce({ type: "setSourceOption", key: "source_label_on", on: true });
    expect(diffDocToPatch(DOC, next)).toEqual({ source_label_on: true });
    expect(diffDocToPatch(next, { ...next, source_credit_on: true })).toEqual({ source_credit_on: true });
  });

  it("merges the look and sends it with the style", () => {
    const next = reduce({ type: "setSourceLabel", patch: { x: null, box: { radius: 60 } } });
    expect(next.style.source_label).toEqual({ color: "#FFFFFF", x: null, y: 0.3, box: { radius: 60, padding: 18 } });
    expect(diffDocToPatch(DOC, next)).toEqual({ style_override: next.style });
  });

  it("overwrites custom start and end with null when switching back to a preset timing", () => {
    const customDoc: EditDoc = {
      ...DOC,
      style: { ...DOC.style, source_label: { color: "#FFFFFF", timing: "custom", start: 2.5, end: 7.5 } },
    };
    const next = reduce({ type: "setSourceLabel", patch: { timing: "start", start: null, end: null } }, customDoc);
    expect(next.style.source_label).toEqual({ color: "#FFFFFF", timing: "start", start: null, end: null });
    expect(diffDocToPatch(customDoc, next)).toEqual({ style_override: next.style });
  });

  it("returns the same document when nothing changes", () => {
    expect(reduce({ type: "setSourceOption", key: "source_label_on", on: false })).toBe(DOC);
    expect(reduce({ type: "setSourceLabel", patch: { x: 0.2, box: { radius: 12 } } })).toBe(DOC);
  });

  it("other actions leave the label alone", () => {
    expect(reduce({ type: "setAspect", aspect: "16:9" }).style).toBe(DOC.style);
    const restyled = reduce({ type: "applyStylePreset", presetStyle: { font_family: "Poppins" } });
    expect(restyled.style.source_label).toEqual(DOC.style.source_label);
    const templated = reduce({ type: "replaceStyle", style: { source_label: { color: "#000000" } } });
    expect(templated.source_label_on).toBe(false);
  });
});
