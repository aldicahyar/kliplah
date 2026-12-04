import { describe, expect, it } from "vitest";
import {
  extractClipSentences,
  normalizeClipPieces,
  resolveHookOverlayStyle,
  resolvePiecePlaybackSegments,
} from "../lib/clipPreview";

describe("clipPreview helpers", () => {
  it("normalizes both start/end and start_sec/end_sec clip pieces", () => {
    const pieces = normalizeClipPieces(
      [
        { start_sec: 12.5, end_sec: 45 },
        { project_id: "proj-2", start: 100, end: 120 },
      ],
      "proj-1",
    );
    expect(pieces).toEqual([
      { projectId: "proj-1", start: 12.5, end: 45 },
      { projectId: "proj-2", start: 100, end: 120 },
    ]);
  });

  it("maps non-ranged and ranged pieces to the matching /api/projects/{id}/proxy URL and local offsets", () => {
    const pieces = normalizeClipPieces(
      [
        { start: 75, end: 95 },
        { start: 610, end: 630 },
      ],
      "proj-r",
    );

    expect(resolvePiecePlaybackSegments(pieces, null)).toEqual([
      {
        index: 0,
        src: "/api/projects/proj-r/proxy",
        localStart: 75,
        localEnd: 95,
        sourceStart: 75,
        sourceEnd: 95,
      },
      {
        index: 1,
        src: "/api/projects/proj-r/proxy",
        localStart: 610,
        localEnd: 630,
        sourceStart: 610,
        sourceEnd: 630,
      },
    ]);

    expect(
      resolvePiecePlaybackSegments(pieces, [
        [60, 300],
        [600, 900],
      ]),
    ).toEqual([
      {
        index: 0,
        src: "/api/projects/proj-r/proxy?range=0",
        localStart: 15,
        localEnd: 35,
        sourceStart: 75,
        sourceEnd: 95,
      },
      {
        index: 1,
        src: "/api/projects/proj-r/proxy?range=1",
        localStart: 10,
        localEnd: 30,
        sourceStart: 610,
        sourceEnd: 630,
      },
    ]);
  });

  it("extracts transcript sentences overlapping clip pieces in order without duplicates", () => {
    const transcript = {
      sentences: [
        { i: 0, start: 0, end: 10, text: "Di luar rentang awal." },
        { i: 1, start: 18, end: 25, text: "Kalimat pembuka klip." },
        { i: 2, start: 25, end: 34, text: "Kalimat tengah klip." },
        { i: 3, start: 50, end: 58, text: "Jeda di luar bagian." },
        { i: 4, start: 78, end: 88, text: "Bagian kedua klip." },
      ],
    };
    const pieces = normalizeClipPieces(
      [
        { start: 20, end: 32 },
        { start: 80, end: 90 },
      ],
      "proj-1",
    );
    expect(extractClipSentences(transcript, pieces)).toEqual([
      { i: 1, start: 18, end: 25, text: "Kalimat pembuka klip." },
      { i: 2, start: 25, end: 34, text: "Kalimat tengah klip." },
      { i: 4, start: 78, end: 88, text: "Bagian kedua klip." },
    ]);
  });

  it("derives hook overlay position and outline from project style + clip style_override", () => {
    const overlay = resolveHookOverlayStyle(
      {
        hook: {
          enabled: true,
          color: "#FFFFFF",
          outline_color: "#000000",
          outline_width: 7,
          position: { anchor: "top", offset_y: 260 },
        },
      },
      {
        hook: {
          color: "#FFD21F",
          position: { anchor: "top", offset_y: 384 },
        },
      },
    );
    expect(overlay).toEqual({
      enabled: true,
      color: "#FFD21F",
      outlineColor: "#000000",
      outlineWidthPx: 2,
      topPct: 20,
    });
  });
});
