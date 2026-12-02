import { Fragment } from "react";

import { splitStructuredMarkers } from "../lib/structuredMarkers";
import type { MessagePart } from "../types";
import { ChartPart } from "./message-parts/ChartPart";
import { CitationPart } from "./message-parts/CitationPart";
import { CodePart } from "./message-parts/CodePart";
import { FilePart } from "./message-parts/FilePart";
import { ImagePart } from "./message-parts/ImagePart";
import { MarkdownPart } from "./message-parts/MarkdownPart";
import { MarkerPending } from "./message-parts/MarkerPending";
import { TablePart } from "./message-parts/TablePart";

export function MessageRenderer({ parts }: { parts: MessagePart[] }) {
  return (
    <div className="message-parts">
      {parts.map((part, index) => {
        if (part == null) return null;
        switch (part.type) {
          case "markdown": {
            const segments = splitStructuredMarkers(part.content);
            if (segments.length === 1 && segments[0].kind === "markdown") {
              return <MarkdownPart key={index} content={part.content} />;
            }
            return (
              <Fragment key={index}>
                {segments.map((segment, i) => {
                  const key = `${index}-${i}`;
                  switch (segment.kind) {
                    case "markdown":
                      return <MarkdownPart key={key} content={segment.content} />;
                    case "code":
                      return <CodePart key={key} language={segment.language} content={segment.content} />;
                    case "pending":
                      return <MarkerPending key={key} marker={segment.marker} />;
                    case "part": {
                      const p = segment.part;
                      if (p.type === "table") {
                        return <TablePart key={key} columns={p.columns} rows={p.rows} />;
                      }
                      if (p.type === "image") {
                        return <ImagePart key={key} url={p.url} alt={p.alt} width={p.width} height={p.height} />;
                      }
                      return (
                        <ChartPart
                          key={key}
                          chartType={p.chartType}
                          title={p.title}
                          categories={p.categories}
                          series={p.series}
                        />
                      );
                    }
                  }
                })}
              </Fragment>
            );
          }
          case "code":
            return <CodePart key={index} language={part.language} content={part.content} />;
          case "table":
            return <TablePart key={index} columns={part.columns} rows={part.rows} />;
          case "chart":
            return <ChartPart key={index} chartType={part.chartType} title={part.title} categories={part.categories} series={part.series} />;
          case "image":
            return <ImagePart key={index} url={part.url} alt={part.alt} width={part.width} height={part.height} />;
          case "file":
            return <FilePart key={index} part={part} />;
          case "citation":
            return <CitationPart key={index} title={part.title} url={part.url} snippet={part.snippet} />;
          default:
            return (
              <div key={index} className="part-unsupported">
                暂不支持的内容类型（{(part as { type: string }).type}）
              </div>
            );
        }
      })}
    </div>
  );
}
