import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { CollaborationTrace } from "../../src/renderer/components/CollaborationTrace";
import { initialState, type AppState } from "../../src/renderer/state";
import { AppProviders } from "../../src/renderer/store";
import type { RendererEvent } from "../../src/renderer/types";
import "../../src/renderer/styles.css";

function renderTrace(overrides: Partial<AppState> = {}) {
  const state: AppState = {
    ...initialState,
    runId: "parent-run",
    collaboration: {
      parentRunId: "parent-run",
      status: "waiting_for_approval",
      reason: "任务可以拆分为并行只读分析",
      tasks: [{ id: "task-1", title: "检查项目结构", role: "explorer", status: "pending" }],
      reports: [],
    },
    ...overrides,
  };
  const dispatch = vi.fn<(event: RendererEvent) => void>();
  render(
    <AppProviders state={state} dispatch={dispatch} notify={vi.fn()}>
      <CollaborationTrace />
    </AppProviders>,
  );
  return dispatch;
}

describe("CollaborationTrace", () => {
  it("协作计划尚未创建时不展示空容器", () => {
    renderTrace({
      collaboration: {
        parentRunId: "parent-run",
        status: "running",
        tasks: [],
        reports: [],
      },
    });

    expect(screen.queryByRole("region", { name: "Agent 协作" })).not.toBeInTheDocument();
  });

  it("展示计划并支持确认执行", () => {
    const dispatch = renderTrace();

    expect(screen.getByText("检查项目结构")).toBeInTheDocument();
    expect(screen.getByText("等待确认")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "确认执行计划" }));

    expect(window.agentDesktop.decideCollaboration).toHaveBeenCalledWith("parent-run", true);
    expect(dispatch).not.toHaveBeenCalled();
  });

  it("失败的只读任务显示重试入口", () => {
    renderTrace({
      collaboration: {
        parentRunId: "parent-run",
        status: "partial_failure",
        tasks: [{ id: "task-1", title: "检查项目结构", role: "reviewer", status: "failed", error_message: "读取失败" }],
        reports: [],
      },
    });

    expect(screen.getByText("读取失败")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "重试子任务" }));
    expect(window.agentDesktop.retryCollaborationTask).toHaveBeenCalledWith("parent-run", "task-1");
  });

  it("运行中的子任务显示停止入口", () => {
    renderTrace({
      collaboration: {
        parentRunId: "parent-run",
        status: "running",
        tasks: [{ id: "task-1", title: "检查项目结构", role: "explorer", status: "running", child_run_id: "child-run" }],
        reports: [],
      },
    });

    fireEvent.click(screen.getByRole("button", { name: "停止子任务" }));
    expect(window.agentDesktop.cancelRun).toHaveBeenCalledWith("child-run");
  });

  it("显示子 Agent 最近摘要、工具次数和可展开的最近三步", () => {
    renderTrace({
      collaboration: {
        parentRunId: "parent-run",
        status: "running",
        tasks: [{
          id: "task-1",
          title: "检查项目结构",
          role: "explorer",
          status: "running",
          toolCount: 4,
          latestProgress: {
            stage: "tool",
            status: "running",
            title: "检查事件链路",
            summary: "正在读取 server 与 renderer 的事件处理",
          },
          recentProgress: [1, 2, 3].map((index) => ({
            stage: "tool",
            status: "running",
            title: `步骤 ${index}`,
            summary: `步骤 ${index} 摘要`,
          })),
        }],
        reports: [],
      },
    });

    expect(screen.getByText("正在读取 server 与 renderer 的事件处理")).toBeInTheDocument();
    expect(screen.getByText("4 次工具调用")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /检查项目结构/ }));
    expect(screen.getByText("步骤 1")).toBeInTheDocument();
    expect(screen.getByText("步骤 2")).toBeInTheDocument();
    expect(screen.getByText("步骤 3")).toBeInTheDocument();
  });
});
