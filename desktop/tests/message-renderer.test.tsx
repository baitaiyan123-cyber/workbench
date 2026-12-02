import { render, screen } from "@testing-library/react";
import { describe, expect, test, vi } from "vitest";

import { MessageRenderer } from "../src/renderer/components/MessageRenderer";
import type { MessagePart } from "../src/renderer/types";

vi.mock("echarts", () => ({
  init: vi.fn(() => ({ setOption: vi.fn(), dispose: vi.fn() })),
}));

describe("MessageRenderer structured markers", () => {
  test("markdown without markers renders unchanged", () => {
    render(<MessageRenderer parts={[{ type: "markdown", content: "# 标题\n正文" }]} />);
    expect(screen.getByRole("heading", { name: "标题" })).toBeInTheDocument();
    expect(screen.getByText("正文")).toBeInTheDocument();
    expect(screen.queryByTestId("marker-pending")).toBeNull();
  });

  test("closed valid table marker renders table component", () => {
    const parts: MessagePart[] = [
      {
        type: "markdown",
        content:
          '```table\n{"columns": ["城市", "人口"], "rows": [["北京", 2189]]}\n```',
      },
    ];
    render(<MessageRenderer parts={parts} />);
    expect(screen.getByText("城市")).toBeInTheDocument();
    expect(screen.getByText("北京")).toBeInTheDocument();
    expect(screen.queryByTestId("marker-pending")).toBeNull();
  });

  test("closed valid chart marker renders chart component", () => {
    const parts: MessagePart[] = [
      {
        type: "markdown",
        content:
          '```chart\n{"chartType": "line", "categories": ["a"], "series": [{"name": "s", "values": [1]}]}\n```',
      },
    ];
    render(<MessageRenderer parts={parts} />);
    expect(screen.getByTestId("part-chart")).toBeInTheDocument();
  });

  test("unclosed chart marker shows pending placeholder", () => {
    const parts: MessagePart[] = [
      { type: "markdown", content: '前言\n```chart\n{"chartType": "pie"' },
    ];
    render(<MessageRenderer parts={parts} />);
    expect(screen.getByText("前言")).toBeInTheDocument();
    expect(screen.getByTestId("marker-pending")).toHaveTextContent("图表生成中");
  });

  test("invalid marker json falls back to code block", () => {
    const parts: MessagePart[] = [
      { type: "markdown", content: '```chart\n{not json\n```' },
    ];
    render(<MessageRenderer parts={parts} />);
    expect(screen.getByText("{not json")).toBeInTheDocument();
    expect(screen.queryByTestId("marker-pending")).toBeNull();
  });
});
