import { describe, expect, test } from "vitest";

import { splitStructuredMarkers } from "../src/renderer/lib/structuredMarkers";

const CHART_OK = '```chart\n{"chartType": "line", "title": "月活", "categories": ["一月", "二月"], "series": [{"name": "MAU", "values": [100, 130]}]}\n```';
const TABLE_OK = '```table\n{"columns": ["城市", "人口"], "rows": [["北京", 2189], ["上海", 2487]]}\n```';
const IMAGE_OK = '```image\n{"url": "https://example.com/a.png", "alt": "架构图"}\n```';
const JSON_BAD = '```chart\n{not json\n```';
const SERIES_MISMATCH = '```chart\n{"chartType": "bar", "categories": ["a", "b"], "series": [{"name": "s", "values": [1]}]}\n```';
const MARKER_UNCLOSED = '```chart\n{"chartType": "pie", "categories": ["a"], "series": [{"name": "s", "values": [1]}]}';

describe("splitStructuredMarkers", () => {
  test("plain content returns single markdown segment verbatim", () => {
    const text = "普通文本\n\n| a | b |\n| - | - |\n| 1 | 2 |";
    expect(splitStructuredMarkers(text)).toEqual([{ kind: "markdown", content: text }]);
  });

  test("closed valid chart marker yields chart part segment", () => {
    const segments = splitStructuredMarkers("结论\n" + CHART_OK);
    expect(segments.map((s) => s.kind)).toEqual(["markdown", "part"]);
    expect(segments[1]).toMatchObject({
      kind: "part",
      part: { type: "chart", chartType: "line", title: "月活" },
    });
  });

  test("closed valid table marker yields table part segment", () => {
    const segments = splitStructuredMarkers(TABLE_OK);
    expect(segments).toHaveLength(1);
    expect(segments[0]).toMatchObject({
      kind: "part",
      part: { type: "table", columns: ["城市", "人口"], rows: [["北京", 2189], ["上海", 2487]] },
    });
  });

  test("closed valid image marker yields image part segment", () => {
    const segments = splitStructuredMarkers("见图\n" + IMAGE_OK + "\n完毕");
    expect(segments.map((s) => s.kind)).toEqual(["markdown", "part", "markdown"]);
    expect(segments[1]).toMatchObject({
      kind: "part",
      part: { type: "image", url: "https://example.com/a.png", alt: "架构图" },
    });
  });

  test("invalid json yields code segment with same semantics as server", () => {
    expect(splitStructuredMarkers(JSON_BAD)).toEqual([
      { kind: "code", language: "chart", content: "{not json" },
    ]);
  });

  test("series length mismatch yields code segment", () => {
    const segments = splitStructuredMarkers(SERIES_MISMATCH);
    expect(segments).toHaveLength(1);
    expect(segments[0]).toMatchObject({ kind: "code", language: "chart" });
  });

  test("unclosed marker yields pending segment", () => {
    expect(splitStructuredMarkers(MARKER_UNCLOSED)).toEqual([
      { kind: "pending", marker: "chart" },
    ]);
  });

  test("unclosed marker keeps preceding prose as markdown", () => {
    const segments = splitStructuredMarkers("前言\n" + MARKER_UNCLOSED);
    expect(segments.map((s) => s.kind)).toEqual(["markdown", "pending"]);
    expect(segments[0]).toEqual({ kind: "markdown", content: "前言" });
  });

  test("non-reserved fence lookalikes stay in markdown", () => {
    const text = "```tables\nnot reserved\n```";
    expect(splitStructuredMarkers(text)).toEqual([{ kind: "markdown", content: text }]);
  });
});
