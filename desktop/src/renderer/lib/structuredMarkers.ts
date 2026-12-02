import type { MessagePart } from "../types";

export type StructuredMarkerKind = "table" | "chart" | "image";

export type MarkerSegment =
  | { kind: "markdown"; content: string }
  | { kind: "code"; language: string; content: string }
  | { kind: "part"; part: Extract<MessagePart, { type: StructuredMarkerKind }> }
  | { kind: "pending"; marker: StructuredMarkerKind };

type MarkerPart = Extract<MessagePart, { type: StructuredMarkerKind }>;

const RESERVED = new Set<string>(["table", "chart", "image"]);
const FENCE_OPEN = /^```([^`]*)$/;

function firstToken(info: string): string {
  const trimmed = info.trim();
  return trimmed ? (trimmed.split(/\s+/)[0] ?? "") : "";
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasOnlyKeys(value: Record<string, unknown>, allowed: string[]): boolean {
  return Object.keys(value).every((key) => key === "type" || allowed.includes(key));
}

function isStringList(value: unknown, maxItems: number, maxLen: number): value is string[] {
  return (
    Array.isArray(value) &&
    value.length <= maxItems &&
    value.every((item) => typeof item === "string" && item.length <= maxLen)
  );
}

function isOptionalString(value: unknown, maxLen: number): boolean {
  return value === undefined || value === null || (typeof value === "string" && value.length <= maxLen);
}

function isOptionalInt(value: unknown): boolean {
  return value === undefined || value === null || (typeof value === "number" && Number.isInteger(value));
}

function validateTable(payload: Record<string, unknown>): boolean {
  if (!hasOnlyKeys(payload, ["columns", "rows"])) return false;
  const { columns, rows } = payload;
  if (!isStringList(columns, 30, 5_000)) return false;
  if (!Array.isArray(rows) || rows.length > 500) return false;
  const width = (columns as string[]).length;
  return rows.every(
    (row) =>
      Array.isArray(row) &&
      row.length <= width &&
      row.every(
        (cell) =>
          cell === null ||
          typeof cell === "number" ||
          (typeof cell === "string" && cell.length <= 5_000),
      ),
  );
}

function validateChart(payload: Record<string, unknown>): boolean {
  if (!hasOnlyKeys(payload, ["chartType", "title", "categories", "series"])) return false;
  const { chartType, title, categories, series } = payload;
  if (chartType !== "line" && chartType !== "bar" && chartType !== "pie") return false;
  if (!isOptionalString(title, 500)) return false;
  if (!isStringList(categories, 500, 500)) return false;
  if (!Array.isArray(series) || series.length > 20) return false;
  const expected = (categories as string[]).length;
  return series.every((item) => {
    if (!isPlainObject(item)) return false;
    if (!hasOnlyKeys(item, ["name", "values"])) return false;
    const { name, values } = item;
    return (
      typeof name === "string" &&
      name.length <= 200 &&
      Array.isArray(values) &&
      values.length <= 500 &&
      values.length === expected &&
      values.every((value) => typeof value === "number" && Number.isFinite(value))
    );
  });
}

function validateImage(payload: Record<string, unknown>): boolean {
  if (!hasOnlyKeys(payload, ["url", "alt", "width", "height"])) return false;
  const { url, alt, width, height } = payload;
  return (
    typeof url === "string" &&
    url.length <= 2_048 &&
    (url.startsWith("http://") || url.startsWith("https://")) &&
    isOptionalString(alt, 500) &&
    isOptionalInt(width) &&
    isOptionalInt(height)
  );
}

function parseReserved(language: string, raw: string): MarkerPart | null {
  let payload: unknown;
  try {
    payload = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isPlainObject(payload)) return null;
  const { type: _ignored, ...rest } = payload;
  if (language === "table") {
    return validateTable(rest) ? { type: "table", ...(rest as { columns: string[]; rows: Array<Array<string | number | null>> }) } : null;
  }
  if (language === "chart") {
    if (!validateChart(rest)) return null;
    const { chartType, title, categories, series } = rest as {
      chartType: "line" | "bar" | "pie";
      title?: string | null;
      categories: string[];
      series: Array<{ name: string; values: number[] }>;
    };
    return {
      type: "chart",
      chartType,
      ...(title !== null && title !== undefined ? { title } : {}),
      categories,
      series,
    };
  }
  if (!validateImage(rest)) return null;
  const { url, alt, width, height } = rest as {
    url: string;
    alt?: string | null;
    width?: number | null;
    height?: number | null;
  };
  return {
    type: "image",
    url,
    ...(alt !== null && alt !== undefined ? { alt } : {}),
    ...(width !== null && width !== undefined ? { width } : {}),
    ...(height !== null && height !== undefined ? { height } : {}),
  };
}

export function splitStructuredMarkers(content: string): MarkerSegment[] {
  const lines = content.split("\n");
  const segments: MarkerSegment[] = [];
  const markdown: string[] = [];
  let foundMarker = false;
  let i = 0;

  const flush = (): void => {
    if (markdown.length === 0) return;
    const text = markdown.join("\n");
    markdown.length = 0;
    if (text.trim().length > 0) segments.push({ kind: "markdown", content: text });
  };

  while (i < lines.length) {
    const line = lines[i];
    const match = FENCE_OPEN.exec(line);
    const token = match ? firstToken(match[1]) : "";
    if (match && RESERVED.has(token)) {
      foundMarker = true;
      flush();
      const block: string[] = [];
      let closed = false;
      i += 1;
      while (i < lines.length) {
        if (lines[i].trim() === "```") {
          closed = true;
          break;
        }
        block.push(lines[i]);
        i += 1;
      }
      const raw = block.join("\n");
      if (!closed) {
        segments.push({ kind: "pending", marker: token as StructuredMarkerKind });
      } else {
        const part = parseReserved(token, raw);
        if (part) {
          segments.push({ kind: "part", part });
        } else {
          segments.push({ kind: "code", language: token, content: raw });
        }
      }
      i += 1;
      continue;
    }
    markdown.push(line);
    i += 1;
  }

  if (!foundMarker) return [{ kind: "markdown", content }];
  flush();
  if (segments.length === 0) return [{ kind: "markdown", content }];
  return segments;
}
