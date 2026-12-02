import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { renderApp } from "../helpers/render-app";
import { buildConversationMessages } from "../../src/renderer/actions";

afterEach(() => {
  vi.restoreAllMocks();
});

function conversationApi() {
  return {
    getAuthState: vi.fn(async () => ({ authenticated: true })),
    listConversations: vi.fn(async () => [
      { id: "c1", title: "会话一", updated_at: "2026-11-20T00:00:00Z", workspace_id: "w1", last_input_tokens: 0, last_output_tokens: 0, context_window_tokens: 0, context_usage_ratio: 0, compression_count: 0 },
      { id: "c2", title: null, updated_at: "2026-11-19T00:00:00Z", workspace_id: null, last_input_tokens: 0, last_output_tokens: 0, context_window_tokens: 0, context_usage_ratio: 0, compression_count: 0 },
      { id: "c3", title: "会话三", updated_at: "2026-11-18T00:00:00Z", workspace_id: "w1", last_input_tokens: 0, last_output_tokens: 0, context_window_tokens: 0, context_usage_ratio: 0, compression_count: 0 },
    ]),
    getWorkspaceById: vi.fn(async (workspaceId: string) => workspaceId === "w1"
      ? { workspaceId: "w1", displayName: "项目A", rootFingerprint: "fingerprint" }
      : null),
  };
}

function rowOf(title: string): HTMLElement {
  const row = screen.getByText(title).closest(".conversation-row");
  if (!(row instanceof HTMLElement)) throw new Error("未找到会话行");
  return row;
}

async function openMenu(title: string, user: ReturnType<typeof userEvent.setup>) {
  await user.click(within(rowOf(title)).getByRole("button", { name: "会话操作" }));
  return screen.findByRole("menu");
}

describe("ConversationList", () => {
  it("build conversation messages from stored parts", () => {
    const messages = buildConversationMessages(
      [
        { id: "m1", run_id: null, role: "user", parts: [{ type: "markdown", content: "查一下" }] },
        {
          id: "m2",
          run_id: "run-1",
          role: "assistant",
          parts: [
            { type: "code", language: "python", content: "print(1)" },
            { type: "table", columns: ["项"], rows: [["值"]] },
          ],
        },
      ],
      { runs: [] },
    );

    expect(messages[0].parts).toEqual([{ type: "markdown", content: "查一下" }]);
    expect(messages[1].parts).toEqual([
      { type: "code", language: "python", content: "print(1)" },
      { type: "table", columns: ["项"], rows: [["值"]] },
    ]);
  });

  it("timeline run contributes parts to assistant message", () => {
    const messages = buildConversationMessages(
      [{ id: "m1", run_id: "run-1", role: "user", parts: [{ type: "markdown", content: "查一下" }] }],
      {
        runs: [{
          run_id: "run-1",
          status: "succeeded",
          parts: [{ type: "markdown", content: "来自时间线的回复" }],
          progress: [],
          reasoning: {},
        }],
      },
    );

    expect(messages).toHaveLength(2);
    expect(messages[1]).toEqual(expect.objectContaining({
      role: "assistant",
      runId: "run-1",
      parts: [{ type: "markdown", content: "来自时间线的回复" }],
    }));
  });

  it("按工作区分组并回退未命名标题", async () => {
    renderApp(conversationApi());
    await screen.findByText("会话一");

    expect(screen.getByText("项目A")).toBeInTheDocument();
    expect(screen.getByText("通用对话")).toBeInTheDocument();
    expect(screen.getByText("未命名会话")).toBeInTheDocument();
    expect(screen.getByText("会话三")).toBeInTheDocument();
    expect(document.querySelectorAll(".conversation-group")).toHaveLength(2);
  });

  it("⋯ 菜单提供重命名并在回车后保存", async () => {
    const { api } = renderApp(conversationApi());
    await screen.findByText("会话一");
    const user = userEvent.setup();

    const menu = await openMenu("会话一", user);
    expect(within(menu).getByRole("menuitem", { name: "重命名" })).toBeInTheDocument();
    expect(within(menu).getByRole("menuitem", { name: "删除" })).toBeInTheDocument();

    await user.click(within(menu).getByRole("menuitem", { name: "重命名" }));
    const input = await screen.findByLabelText("重命名会话");
    expect(input).toHaveValue("会话一");

    await user.clear(input);
    await user.type(input, "新标题{Enter}");

    await waitFor(() => expect(api.renameConversation).toHaveBeenCalledWith("c1", "新标题"));
    expect(await screen.findByText("新标题")).toBeInTheDocument();
  });

  it("Escape 取消重命名且不调用接口", async () => {
    const { api } = renderApp(conversationApi());
    await screen.findByText("会话一");
    const user = userEvent.setup();

    const menu = await openMenu("会话一", user);
    await user.click(within(menu).getByRole("menuitem", { name: "重命名" }));
    const input = await screen.findByLabelText("重命名会话");
    await user.type(input, "临时{Escape}");

    expect(api.renameConversation).not.toHaveBeenCalled();
    expect(screen.queryByLabelText("重命名会话")).not.toBeInTheDocument();
    expect(screen.getByText("会话一")).toBeInTheDocument();
  });

  it("输入框失焦后保存重命名", async () => {
    const { api } = renderApp(conversationApi());
    await screen.findByText("会话一");
    const user = userEvent.setup();

    const menu = await openMenu("会话一", user);
    await user.click(within(menu).getByRole("menuitem", { name: "重命名" }));
    const input = await screen.findByLabelText("重命名会话");
    await user.clear(input);
    await user.type(input, "失焦标题");
    fireEvent.blur(input);

    await waitFor(() => expect(api.renameConversation).toHaveBeenCalledWith("c1", "失焦标题"));
  });

  it("删除会话需要二次确认，确认后移除列表项", async () => {
    const { api } = renderApp(conversationApi());
    await screen.findByText("会话一");
    const user = userEvent.setup();

    const menu = await openMenu("会话一", user);
    await user.click(within(menu).getByRole("menuitem", { name: "删除" }));

    const dialog = await screen.findByRole("dialog", { name: "删除会话" });
    expect(dialog).toHaveTextContent("会话一");
    expect(api.deleteConversation).not.toHaveBeenCalled();

    await user.click(within(dialog).getByRole("button", { name: "确认删除" }));
    await waitFor(() => expect(api.deleteConversation).toHaveBeenCalledWith("c1"));
    await waitFor(() => expect(screen.queryByText("会话一")).not.toBeInTheDocument());
  });

  it("取消二次确认时不删除会话", async () => {
    const { api } = renderApp(conversationApi());
    await screen.findByText("会话一");
    const user = userEvent.setup();

    const menu = await openMenu("会话一", user);
    await user.click(within(menu).getByRole("menuitem", { name: "删除" }));

    const dialog = await screen.findByRole("dialog", { name: "删除会话" });
    await user.click(within(dialog).getByRole("button", { name: "取消" }));

    expect(screen.queryByRole("dialog", { name: "删除会话" })).not.toBeInTheDocument();
    expect(api.deleteConversation).not.toHaveBeenCalled();
    expect(screen.getByText("会话一")).toBeInTheDocument();
  });

  it("打开历史会话时恢复推理过程并默认折叠", async () => {
    const api = {
      ...conversationApi(),
      getConversationMessages: vi.fn(async () => [
        { id: "m1", run_id: "run-1", role: "user" as const, parts: [{ type: "markdown" as const, content: "查一下" }] },
        { id: "m2", run_id: "run-1", role: "assistant" as const, parts: [{ type: "markdown" as const, content: "最终答案" }] },
      ]),
      getConversationTimeline: vi.fn(async () => ({
        runs: [{
          run_id: "run-1",
          status: "succeeded",
          parts: [{ type: "markdown" as const, content: "最终答案" }],
          progress: [{
            stage: "analysis",
            status: "running",
            title: "正在分析任务",
            summary: "判断下一步动作",
            step_id: "step-1",
          }],
          reasoning: { "step-1": "历史推理内容" },
        }],
      })),
    };
    renderApp(api);
    await screen.findByText("会话一");
    const user = userEvent.setup();

    await user.click(screen.getByText("会话一"));

    expect(await screen.findByText("最终答案")).toBeInTheDocument();
    expect(screen.getByText("正在分析任务")).toBeInTheDocument();
    expect(screen.getByText("历史推理内容", { selector: ".progress-preview-text" })).toBeInTheDocument();

    const groupToggle = screen.getByRole("button", { name: /已完成/ });
    expect(groupToggle).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("button", { name: /推理过程/ })).not.toBeInTheDocument();

    await user.click(groupToggle);

    const toggle = screen.getByRole("button", { name: /推理过程/ });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByText("历史推理内容", { selector: ".progress-reasoning-body" })).not.toBeInTheDocument();

    await user.click(toggle);

    expect(await screen.findByText("历史推理内容", { selector: ".progress-reasoning-body" })).toBeInTheDocument();
  });

  it("打开历史会话时恢复运行耗时", async () => {
    const api = {
      ...conversationApi(),
      getConversationMessages: vi.fn(async () => [
        { id: "m1", run_id: "run-1", role: "user" as const, parts: [{ type: "markdown" as const, content: "查一下" }] },
        { id: "m2", run_id: "run-1", role: "assistant" as const, parts: [{ type: "markdown" as const, content: "最终答案" }] },
      ]),
      getConversationTimeline: vi.fn(async () => ({
        runs: [{
          run_id: "run-1",
          status: "succeeded",
          parts: [{ type: "markdown" as const, content: "最终答案" }],
          progress: [{
            stage: "analysis",
            status: "succeeded",
            title: "分析完成",
            summary: "",
            step_id: "step-1",
          }],
          reasoning: {},
          duration_ms: 4200,
        }],
      })),
    };
    renderApp(api);
    await screen.findByText("会话一");
    const user = userEvent.setup();

    await user.click(screen.getByText("会话一"));

    expect(await screen.findByText("4 秒")).toBeInTheDocument();
  });

  it("打开历史会话时恢复命令输出块", async () => {
    const api = {
      ...conversationApi(),
      getConversationMessages: vi.fn(async () => [
        { id: "m1", run_id: "run-1", role: "user" as const, parts: [{ type: "markdown" as const, content: "运行测试" }] },
        { id: "m2", run_id: "run-1", role: "assistant" as const, parts: [{ type: "markdown" as const, content: "测试通过" }] },
      ]),
      getConversationTimeline: vi.fn(async () => ({
        runs: [{
          run_id: "run-1",
          status: "succeeded",
          parts: [{ type: "markdown" as const, content: "测试通过" }],
          progress: [{
            stage: "command",
            status: "succeeded",
            title: "命令执行完成",
            summary: "退出码 0",
            command: "npm test",
            exit_code: 0,
            output: "all green\n",
          }],
          reasoning: {},
        }],
      })),
    };
    renderApp(api);
    await screen.findByText("会话一");
    const user = userEvent.setup();

    await user.click(screen.getByText("会话一"));

    expect(await screen.findByText("测试通过")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /已完成/ }));

    const toggle = await screen.findByRole("button", { name: /命令输出/ });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByText(/all green/, { selector: ".progress-output-body" })).not.toBeInTheDocument();

    await user.click(toggle);

    expect(await screen.findByText(/all green/, { selector: ".progress-output-body" })).toBeInTheDocument();
  });

  it("失败运行用已生成的部分输出补齐回复", async () => {
    const api = {
      ...conversationApi(),
      getConversationMessages: vi.fn(async () => [
        { id: "m1", run_id: "run-1", role: "user" as const, parts: [{ type: "markdown" as const, content: "查一下" }] },
      ]),
      getConversationTimeline: vi.fn(async () => ({
        runs: [{
          run_id: "run-1",
          status: "failed",
          parts: [{ type: "markdown" as const, content: "已经生成的部分内容" }],
          progress: [],
          reasoning: {},
        }],
      })),
    };
    renderApp(api);
    await screen.findByText("会话一");
    const user = userEvent.setup();

    await user.click(screen.getByText("会话一"));

    expect(await screen.findByText("已经生成的部分内容")).toBeInTheDocument();
  });

  it("打开进行中的会话时恢复实时进度与待确认审批", async () => {
    const approveWorkspaceChange = vi.fn(async () => undefined);
    const api = {
      ...conversationApi(),
      approveWorkspaceChange,
      getConversationMessages: vi.fn(async () => [
        { id: "m1", run_id: "run-1", role: "user" as const, parts: [{ type: "markdown" as const, content: "运行测试" }] },
      ]),
      getConversationTimeline: vi.fn(async () => ({
        runs: [{
          run_id: "run-1",
          status: "running",
          parts: [],
          progress: [{
            stage: "command",
            status: "waiting",
            title: "等待确认命令",
            summary: "",
            command: "npm test",
          }],
          reasoning: {},
        }],
      })),
      getPendingApproval: vi.fn(async () => ({
        type: "tool.approval_required",
        request_id: "req-live",
        path: ".",
        operation: "workspace.exec",
        patch: "",
        command: "npm test",
        cwd: ".",
        timeout_ms: 30000,
        sandbox: "seatbelt",
      })),
    };
    renderApp(api);
    await screen.findByText("会话一");
    const user = userEvent.setup();

    await user.click(screen.getByText("会话一"));

    expect(await screen.findByText("等待确认命令")).toBeInTheDocument();
    expect(await screen.findByText("需要确认执行命令")).toBeInTheDocument();
    expect(screen.getByText("执行中")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "运行" }));
    await waitFor(() => expect(approveWorkspaceChange).toHaveBeenCalledWith("req-live"));
  });

  it("侧栏滚动时关闭会话菜单", async () => {
    renderApp(conversationApi());
    await screen.findByText("会话一");
    const user = userEvent.setup();

    await openMenu("会话一", user);
    fireEvent.scroll(document.querySelector(".recent-conversations") as HTMLElement);

    await waitFor(() => expect(screen.queryByRole("menu")).not.toBeInTheDocument());
  });
});
