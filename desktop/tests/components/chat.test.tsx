import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { renderApp } from "../helpers/render-app";

const authenticated = {
  getAuthState: vi.fn(async () => ({ authenticated: true })),
};

function progressEvent() {
  return {
    type: "run.event" as const,
    eventName: "agent.progress",
    data: {
      stage: "analysis",
      status: "running",
      title: "正在分析任务",
      summary: "判断下一步动作",
    },
  };
}

describe("ChatTranscript", () => {
  it("已完成助手回复保持 WorkBench logo", async () => {
    const { emit } = renderApp(authenticated);
    await screen.findByText("可直接开始聊天");

    act(() => {
      emit({ type: "message.appended", message: { role: "assistant", parts: [{ type: "markdown", content: "已完成回复" }] } });
    });

    const message = (await screen.findByText("已完成回复")).closest("article");
    expect(message).not.toBeNull();
    expect(within(message as HTMLElement).getByRole("img", { name: "WorkBench assistant logo" }))
      .toBeInTheDocument();
  });

  it("transcript renders markdown part through MessageRenderer", async () => {
    const { emit } = renderApp(authenticated);
    await screen.findByText("可直接开始聊天");

    act(() => {
      emit({ type: "message.appended", message: { role: "assistant", parts: [{ type: "markdown", content: "**加粗**内容" }] } });
    });

    const bold = await screen.findByText("加粗");
    expect(bold.tagName).toBe("STRONG");
    expect(bold.closest(".part-markdown")).not.toBeNull();
  });

  it("流式助手回复展示 WorkBench logo", async () => {
    const { emit } = renderApp(authenticated);
    await screen.findByText("可直接开始聊天");

    act(() => {
      emit({ type: "run.started" });
      emit(progressEvent());
    });

    expect(within(await screen.findByRole("status")).getByRole("img", { name: "WorkBench assistant logo" }))
      .toBeInTheDocument();
  });

  it("实时协作区块嵌套在 assistant 消息内", async () => {
    const { emit } = renderApp(authenticated);
    await screen.findByText("可直接开始聊天");

    act(() => {
      emit({ type: "run.started", runId: "parent-1" });
      emit({
        type: "run.event",
        runId: "parent-1",
        eventName: "orchestration.plan_created",
        data: {
          reason: "需要并行查询",
          tasks: [{ id: "task-1", title: "查询资料", role: "researcher" }],
        },
      });
    });

    const message = await screen.findByRole("status");
    expect(within(message).getByRole("region", { name: "Agent 协作" })).toBeInTheDocument();
    expect(message.querySelector(".collaboration-trace")).not.toBeNull();
  });

  it("流式增量更新同一个消息节点而不是重建", async () => {
    const { emit } = renderApp(authenticated);
    await screen.findByText("可直接开始聊天");

    act(() => {
      emit({ type: "run.started" });
      emit(progressEvent());
    });

    expect(await screen.findByText("正在分析任务")).toBeInTheDocument();
    expect(screen.getByText("执行中")).toBeInTheDocument();
    expect(screen.queryByText("判断下一步动作")).not.toBeInTheDocument();

    act(() => {
      emit({ type: "run.event", eventName: "assistant.delta", data: { content: "第一段" } });
    });
    const content = await screen.findByText("第一段");

    act(() => {
      emit({ type: "run.event", eventName: "assistant.delta", data: { content: "第二段" } });
    });

    expect(screen.getByText("第一段第二段")).toBe(content);
  });

  it("确认本地修改后调用审批接口并清空待确认状态", async () => {
    const approveWorkspaceChange = vi.fn(async () => undefined);
    const { emit } = renderApp({ ...authenticated, approveWorkspaceChange });
    await screen.findByText("可直接开始聊天");
    const user = userEvent.setup();

    act(() => {
      emit({ type: "run.started" });
      emit(progressEvent());
      emit({
        type: "tool.approval_required",
        request_id: "req-1",
        path: "src/main.py",
        operation: "workspace.edit",
        patch: "-old\n+new",
      });
    });

    expect(await screen.findByText("需要确认本地修改")).toBeInTheDocument();
    expect(screen.getByText("src/main.py")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "确认应用" }));

    await waitFor(() => expect(approveWorkspaceChange).toHaveBeenCalledWith("req-1"));
    await waitFor(() => expect(screen.queryByText("需要确认本地修改")).not.toBeInTheDocument());
  });

  it("每轮 AI 回复各自保留进度与推理", async () => {
    const { emit } = renderApp(authenticated);
    await screen.findByText("可直接开始聊天");
    const user = userEvent.setup();

    const finishRun = (stepId: string, title: string, answer: string) => {
      act(() => {
        emit({ type: "message.appended", message: { role: "user", parts: [{ type: "markdown", content: "问题" }] } });
        emit({ type: "run.started" });
        emit({
          type: "run.event",
          eventName: "agent.progress",
          data: { stage: "analysis", status: "running", title, summary: "", step_id: stepId },
        });
        emit({
          type: "run.event",
          eventName: "assistant.reasoning.delta",
          data: { content: `${title}推理`, step_id: stepId },
        });
        emit({ type: "run.event", eventName: "assistant.delta", data: { content: answer } });
        emit({ type: "run.event", eventName: "run.completed", data: { content: answer } });
      });
    };

    finishRun("step-1", "第一轮分析", "第一轮回答");
    finishRun("step-2", "第二轮分析", "第二轮回答");

    expect(await screen.findByText("第一轮回答")).toBeInTheDocument();
    expect(screen.getByText("第二轮回答")).toBeInTheDocument();
    expect(screen.getByText("第一轮分析")).toBeInTheDocument();
    expect(screen.getByText("第二轮分析")).toBeInTheDocument();

    const groupToggles = screen.getAllByRole("button", { name: /已完成/ });
    expect(groupToggles).toHaveLength(2);
    expect(groupToggles[0]).toHaveAttribute("aria-expanded", "false");

    await user.click(groupToggles[0]);

    const reasoningToggles = screen.getAllByRole("button", { name: /推理过程/ });
    expect(reasoningToggles).toHaveLength(1);
    expect(reasoningToggles[0]).toHaveAttribute("aria-expanded", "false");

    await user.click(reasoningToggles[0]);

    expect(await screen.findByText("第一轮分析推理", { selector: ".progress-reasoning-body" })).toBeInTheDocument();
    expect(screen.queryByText("第二轮分析推理", { selector: ".progress-reasoning-body" })).not.toBeInTheDocument();
  });

  it("展示当前步骤的推理过程并支持折叠", async () => {
    const { emit } = renderApp(authenticated);
    await screen.findByText("可直接开始聊天");
    const user = userEvent.setup();

    act(() => {
      emit({ type: "run.started" });
      emit({
        type: "run.event",
        eventName: "agent.progress",
        data: {
          stage: "analysis",
          status: "running",
          title: "正在分析任务",
          summary: "判断下一步动作",
          step_id: "step-1",
        },
      });
      emit({
        type: "run.event",
        eventName: "assistant.reasoning.delta",
        data: { content: "需要先确认工作区结构", step_id: "step-1" },
      });
    });

    expect(await screen.findByText("需要先确认工作区结构", { selector: ".progress-preview-text" })).toBeInTheDocument();
    expect(screen.queryByText("需要先确认工作区结构", { selector: ".progress-reasoning-body" })).not.toBeInTheDocument();

    const groupToggle = screen.getByRole("button", { name: /执行中/ });
    expect(groupToggle).toHaveAttribute("aria-expanded", "false");

    await user.click(groupToggle);
    expect(groupToggle).toHaveAttribute("aria-expanded", "true");

    const toggle = screen.getByRole("button", { name: /推理过程/ });
    expect(toggle).toHaveAttribute("aria-expanded", "false");

    await user.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(await screen.findByText("需要先确认工作区结构", { selector: ".progress-reasoning-body" })).toBeInTheDocument();

    await user.click(toggle);
    expect(screen.queryByText("需要先确认工作区结构", { selector: ".progress-reasoning-body" })).not.toBeInTheDocument();
  });

  it("命令审批展示命令信息并在确认后调用接口", async () => {
    const approveWorkspaceChange = vi.fn(async () => undefined);
    const { emit } = renderApp({ ...authenticated, approveWorkspaceChange });
    await screen.findByText("可直接开始聊天");
    const user = userEvent.setup();

    act(() => {
      emit({ type: "run.started" });
      emit({
        type: "tool.approval_required",
        request_id: "req-cmd",
        path: ".",
        operation: "workspace.exec",
        patch: "",
        command: "npm test",
        cwd: "desktop",
        timeout_ms: 30000,
        sandbox: "seatbelt",
      });
    });

    expect(await screen.findByText("需要确认执行命令")).toBeInTheDocument();
    expect(screen.getByText("npm test")).toBeInTheDocument();
    expect(screen.queryByText(/desktop/)).not.toBeInTheDocument();
    expect(screen.queryByText(/seatbelt/)).not.toBeInTheDocument();
    expect(screen.queryByText("命令会在系统沙箱中运行，可读写当前工作区并访问网络。"))
      .not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "运行" }));

    await waitFor(() => expect(approveWorkspaceChange).toHaveBeenCalledWith("req-cmd"));
    await waitFor(() => expect(screen.queryByText("需要确认执行命令")).not.toBeInTheDocument());
  });

  it("命令输出默认折叠并可展开查看", async () => {
    const { emit } = renderApp(authenticated);
    await screen.findByText("可直接开始聊天");
    const user = userEvent.setup();

    act(() => {
      emit({
        type: "run.event",
        eventName: "agent.progress",
        data: {
          stage: "command",
          status: "succeeded",
          title: "命令执行完成",
          summary: "退出码 0",
          command: "echo hello",
          exit_code: 0,
          output: "hello\n",
        },
      });
    });

    expect(await screen.findByText("命令执行完成")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /已完成/ }));

    const toggle = await screen.findByRole("button", { name: /命令输出/ });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByText(/hello/, { selector: ".progress-output-body" })).not.toBeInTheDocument();

    await user.click(toggle);

    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(await screen.findByText(/hello/, { selector: ".progress-output-body" })).toBeInTheDocument();
  });

  it("失败命令的输出块展示退出码与 stderr", async () => {
    const { emit } = renderApp(authenticated);
    await screen.findByText("可直接开始聊天");
    const user = userEvent.setup();

    act(() => {
      emit({
        type: "run.event",
        eventName: "agent.progress",
        data: {
          stage: "command",
          status: "failed",
          title: "命令执行失败",
          summary: "命令未完成",
          command: "npm test",
          exit_code: 1,
          output: "[stderr]\nboom\n",
        },
      });
    });

    expect(await screen.findByText("命令执行失败")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /已完成/ }));

    const toggle = await screen.findByRole("button", { name: /退出码 1/ });
    await user.click(toggle);

    expect(await screen.findByText(/boom/, { selector: ".progress-output-body" })).toBeInTheDocument();
  });

  it("新建会话后不再显示旧的审批卡片", async () => {
    const { emit } = renderApp(authenticated);
    await screen.findByText("可直接开始聊天");
    const user = userEvent.setup();

    act(() => {
      emit({ type: "run.started" });
      emit({
        type: "tool.approval_required",
        request_id: "req-old",
        path: "src/main.py",
        operation: "workspace.edit",
        patch: "+new",
      });
    });
    expect(await screen.findByText("需要确认本地修改")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /新建会话/ }));

    await waitFor(() => expect(screen.queryByText("需要确认本地修改")).not.toBeInTheDocument());
  });

  it("拒绝本地修改时调用拒绝接口", async () => {
    const rejectWorkspaceChange = vi.fn(async () => undefined);
    const { emit } = renderApp({ ...authenticated, rejectWorkspaceChange });
    await screen.findByText("可直接开始聊天");
    const user = userEvent.setup();

    act(() => {
      emit({ type: "run.started" });
      emit(progressEvent());
      emit({
        type: "tool.approval_required",
        request_id: "req-2",
        path: "src/main.py",
        operation: "workspace.edit",
        patch: "+new",
      });
    });

    await user.click(await screen.findByRole("button", { name: "拒绝" }));

    await waitFor(() => expect(rejectWorkspaceChange).toHaveBeenCalledWith("req-2"));
    await waitFor(() => expect(screen.queryByText("需要确认本地修改")).not.toBeInTheDocument());

    act(() => {
      emit({
        type: "run.event",
        eventName: "tool.failed",
        data: { status: "rejected", error_message: "用户拒绝了本地修改" },
      });
      emit({
        type: "run.event",
        eventName: "run.completed",
        data: { content: "好的，已取消本次修改" },
      });
    });

    expect(await screen.findByText("好的，已取消本次修改")).toBeInTheDocument();
  });
});
