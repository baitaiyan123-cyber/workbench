import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { MessageRenderer } from "../../src/renderer/components/MessageRenderer";
import type { MessagePart } from "../../src/renderer/types";

const chartMocks = vi.hoisted(() => {
  const setOption = vi.fn();
  const dispose = vi.fn();
  const init = vi.fn((_element: HTMLElement) => ({ setOption, dispose }));
  return { init, setOption, dispose };
});

vi.mock("echarts", () => ({ init: chartMocks.init }));

describe("MessageRenderer", () => {
  it("renders markdown as formatted output", () => {
    render(
      <MessageRenderer
        parts={[{ type: "markdown", content: "# 标题\n\n| a | b |\n| --- | --- |\n| 1 | 2 |" }]}
      />,
    );

    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("标题");
    expect(screen.getByRole("table")).toBeInTheDocument();
    expect(screen.getByRole("columnheader", { name: "a" })).toBeInTheDocument();
  });

  it("renders code with language class and copy button", async () => {
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });

    const { container } = render(
      <MessageRenderer parts={[{ type: "code", language: "python", content: "print(1)" }]} />,
    );

    const code = container.querySelector("code");
    expect(code).toHaveClass("python");
    expect(screen.getByRole("button", { name: "复制" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "复制" }));
    await vi.waitFor(() => expect(writeText).toHaveBeenCalledWith("print(1)"));
  });

  it("renders table cells with null placeholder", () => {
    render(
      <MessageRenderer parts={[{ type: "table", columns: ["项", "值"], rows: [["大小", null]] }]} />,
    );

    expect(screen.getByRole("table")).toBeInTheDocument();
    expect(screen.getByRole("columnheader", { name: "项" })).toBeInTheDocument();
    expect(screen.getByText("—")).toBeInTheDocument();
    expect(screen.getByText("大小")).toBeInTheDocument();
  });

  it("renders chart container without crashing", () => {
    const { container } = render(
      <MessageRenderer
        parts={[{
          type: "chart",
          chartType: "bar",
          title: "销量",
          categories: ["一月", "二月"],
          series: [{ name: "销量", values: [10, 20] }],
        }]}
      />,
    );

    expect(chartMocks.init).toHaveBeenCalledTimes(1);
    const element = chartMocks.init.mock.calls[0][0];
    expect(element).toBeInstanceOf(HTMLElement);
    expect(container.querySelector(".part-chart")).toBe(element);
    expect(chartMocks.setOption).toHaveBeenCalledWith(
      expect.objectContaining({
        series: [expect.objectContaining({ data: [10, 20] })],
      }),
    );
  });

  it("does not re-init chart when streaming appends text after marker", () => {
    chartMocks.init.mockClear();
    chartMocks.setOption.mockClear();
    chartMocks.dispose.mockClear();
    const chartMarker =
      '```chart\n{"chartType": "bar", "categories": ["一月"], "series": [{"name": "销量", "values": [10]}]}\n```';
    const { rerender } = render(
      <MessageRenderer parts={[{ type: "markdown", content: chartMarker }]} />,
    );

    expect(chartMocks.init).toHaveBeenCalledTimes(1);

    rerender(
      <MessageRenderer parts={[{ type: "markdown", content: `${chartMarker}\n\n后续流式文字` }]} />,
    );
    rerender(
      <MessageRenderer parts={[{ type: "markdown", content: `${chartMarker}\n\n后续流式文字，继续追加。` }]} />,
    );

    expect(chartMocks.init).toHaveBeenCalledTimes(1);
    expect(chartMocks.dispose).not.toHaveBeenCalled();
  });

  it("image failure shows placeholder", () => {
    const { container } = render(
      <MessageRenderer parts={[{ type: "image", url: "https://example.com/a.png", alt: "示意图" }]} />,
    );

    const image = container.querySelector("img");
    expect(image).toHaveAttribute("src", "https://example.com/a.png");
    fireEvent.error(image as HTMLImageElement);

    expect(container.querySelector(".part-image-error")).toHaveTextContent("示意图");
    expect(container.querySelector("img")).toBeNull();
  });

  it("unknown part type renders unsupported placeholder", () => {
    render(<MessageRenderer parts={[{ type: "video" } as unknown as MessagePart]} />);

    expect(screen.getByText("暂不支持的内容类型（video）")).toBeInTheDocument();
  });

  it("renders structured parts with missing fields without crashing", () => {
    const { container } = render(
      <MessageRenderer
        parts={[
          { type: "table" } as unknown as MessagePart,
          { type: "chart" } as unknown as MessagePart,
        ]}
      />,
    );

    expect(container.querySelector(".part-table")).toBeInTheDocument();
    expect(container.querySelector(".part-chart")).toBeInTheDocument();
  });

  it("skips nullish part entries", () => {
    const { container } = render(
      <MessageRenderer parts={[undefined, { type: "markdown", content: "内容" }] as unknown as MessagePart[]} />,
    );

    expect(container.querySelector(".part-markdown")).toHaveTextContent("内容");
  });

  it("citation renders safe link", () => {
    render(
      <MessageRenderer
        parts={[{
          type: "citation",
          citationId: "cite-1",
          title: "参考来源",
          url: "https://example.com/page",
          snippet: "来源摘要",
        }]}
      />,
    );

    const link = screen.getByRole("link", { name: "参考来源" });
    expect(link).toHaveAttribute("href", "https://example.com/page");
    expect(link).toHaveAttribute("target", "_blank");
    expect(link.getAttribute("rel")).toContain("noopener");
    expect(screen.getByText("来源摘要")).toBeInTheDocument();
  });
});
