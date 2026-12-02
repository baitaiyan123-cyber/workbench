import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ProgressTrace } from "../../src/renderer/components/ProgressTrace";

afterEach(() => {
  vi.useRealTimers();
});

const progress = [
  { stage: "analysis", status: "succeeded", title: "第一步分析", summary: "分析完成", stepId: "step-1" },
  { stage: "tool", status: "running", title: "第二步搜索", summary: "正在搜索", stepId: "step-2" },
];

describe("ProgressTrace", () => {
  it("默认收起，只展示最新节点和一行推理", () => {
    render(
      <ProgressTrace
        progress={progress}
        reasoning={{ "step-1": "第一步推理", "step-2": "第一行推理\n第二行推理" }}
        processing
      />,
    );

    const header = screen.getByRole("button", { name: /执行中/ });
    expect(header).toHaveAttribute("aria-expanded", "false");
    expect(screen.getByText("第二步搜索")).toBeInTheDocument();
    expect(screen.queryByText("第一步分析")).not.toBeInTheDocument();
    expect(screen.getByText("第一行推理", { selector: ".progress-preview-text" })).toBeInTheDocument();
    expect(screen.queryByText(/第二行推理/)).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /推理过程/ })).not.toBeInTheDocument();
  });

  it("展开后展示全部节点，每一步推理可单独展开", async () => {
    const user = userEvent.setup();
    render(
      <ProgressTrace
        progress={progress}
        reasoning={{ "step-1": "第一步推理", "step-2": "第二步推理" }}
        processing={false}
      />,
    );

    await user.click(screen.getByRole("button", { name: /已完成/ }));

    expect(screen.getByText("第一步分析")).toBeInTheDocument();
    expect(screen.getByText("第二步搜索")).toBeInTheDocument();
    expect(screen.getByText("分析完成")).toBeInTheDocument();
    expect(screen.queryByText("第一步推理")).not.toBeInTheDocument();

    const toggles = screen.getAllByRole("button", { name: /推理过程/ });
    expect(toggles).toHaveLength(2);
    expect(toggles[0]).toHaveAttribute("aria-expanded", "false");

    await user.click(toggles[0]);

    expect(screen.getByText("第一步推理")).toBeInTheDocument();
    expect(screen.queryByText("第二步推理")).not.toBeInTheDocument();
  });

  it("执行过程中累加已用秒数，完成后停止累加", () => {
    vi.useFakeTimers();
    const { rerender } = render(<ProgressTrace progress={progress} reasoning={{}} processing />);

    expect(screen.getByText("0 秒")).toBeInTheDocument();

    act(() => {
      vi.advanceTimersByTime(3000);
    });
    expect(screen.getByText("3 秒")).toBeInTheDocument();

    rerender(<ProgressTrace progress={progress} reasoning={{}} processing={false} />);
    act(() => {
      vi.advanceTimersByTime(5000);
    });
    expect(screen.getByText("3 秒")).toBeInTheDocument();
  });

  it("历史运行按总耗时展示已用秒数", () => {
    render(<ProgressTrace progress={progress} reasoning={{}} processing={false} durationMs={4200} />);

    expect(screen.getByText("4 秒")).toBeInTheDocument();
  });

  it("没有计时信息的历史运行不展示秒数", () => {
    render(<ProgressTrace progress={progress} reasoning={{}} processing={false} />);

    expect(screen.queryByText(/秒/)).not.toBeInTheDocument();
  });

  it("带 source 的进度渲染派生文案", () => {
    render(
      <ProgressTrace
        progress={[{ stage: "mcp", status: "running", title: "旧标题", summary: "", source: "mcp", tool: "analyze_design", connectorName: "lanhu-mcp" }]}
        reasoning={{}}
        processing
      />,
    );

    expect(screen.getByText("正在调用 MCP 工具：analyze_design")).toBeInTheDocument();
    expect(screen.queryByText("旧标题")).not.toBeInTheDocument();
  });

  it("没有 source 的历史进度渲染原标题", () => {
    render(
      <ProgressTrace
        progress={[{ stage: "web_search", status: "succeeded", title: "联网检索完成", summary: "旧摘要" }]}
        reasoning={{}}
        processing={false}
      />,
    );

    expect(screen.getByText("联网检索完成")).toBeInTheDocument();
  });

  it("blocked 状态显示已停止重复调用", () => {
    render(
      <ProgressTrace
        progress={[{ stage: "mcp", status: "blocked", title: "MCP 调用失败", summary: "返回数据过大", source: "mcp", tool: "analyze_design" }]}
        reasoning={{}}
        processing={false}
      />,
    );

    expect(screen.getByText("已停止重复调用")).toBeInTheDocument();
  });
});
