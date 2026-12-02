import { describe, expect, it, vi } from "vitest";

import { buildConversationMessages, findActiveParentRun, normalizeCollaboration, timelineProgress } from "../src/renderer/actions";
import { getChatLockMessage, initialState, reduce, validateAuthInput } from "../src/renderer/state";

describe("中文工作台状态", () => {
  it("重开协作会话时优先选择活跃父 run 而不是子 run", () => {
    const activeParent = findActiveParentRun([
      { run_id: "parent-1", role: "parent", status: "waiting_for_approval", parts: [], progress: [], reasoning: {} },
      { run_id: "child-1", parent_run_id: "parent-1", role: "implementer", status: "running", parts: [], progress: [], reasoning: {} },
    ]);

    expect(activeParent?.run_id).toBe("parent-1");
  });

  it("将历史协作进度从服务端字段归一化为 renderer 字段", () => {
    const collaboration = normalizeCollaboration({
      parentRunId: "parent-1",
      status: "running",
      tasks: [{
        id: "task-1",
        title: "检查代码",
        role: "explorer",
        status: "running",
        latest_progress: {
          stage: "tool",
          status: "running",
          title: "读取文件",
          summary: "检查项目结构",
          tool: "workspace.read",
          duration_ms: 1200,
        },
        recent_progress: [{
          stage: "tool",
          status: "running",
          title: "读取文件",
          summary: "检查项目结构",
        }],
        tool_count: 4,
      }],
      reports: [],
    } as unknown as NonNullable<Parameters<typeof normalizeCollaboration>[0]>);

    const task = collaboration!.tasks[0];
    expect(task.latestProgress?.title).toBe("读取文件");
    expect(task.latestProgress?.durationMs).toBe(1200);
    expect(task.recentProgress).toHaveLength(1);
    expect(task.toolCount).toBe(4);
  });

  it("历史 assistant 消息保留协作状态", () => {
    const messages = buildConversationMessages(
      [{ id: "message-1", run_id: "parent-1", role: "assistant", parts: [{ type: "markdown", content: "最终报告" }] }],
      {
        runs: [{
          run_id: "parent-1",
          role: "parent",
          status: "succeeded",
          parts: [{ type: "markdown", content: "最终报告" }],
          progress: [],
          reasoning: {},
          collaboration: {
            parentRunId: "parent-1",
            status: "succeeded",
            tasks: [{ id: "task-1", title: "查询资料", role: "researcher", status: "succeeded" }],
            reports: [],
          },
        }],
      },
    );

    expect(messages[0]).toEqual(expect.objectContaining({
      role: "assistant",
      runId: "parent-1",
      collaboration: expect.objectContaining({
        parentRunId: "parent-1",
        tasks: [expect.objectContaining({ title: "查询资料" })],
      }),
    }));
  });

  it("收到本地修改请求时进入等待确认状态", () => {
    const state = reduce(initialState, {
      type: "tool.approval_required",
      request_id: "req_1",
      path: "src/main.py",
      operation: "workspace.edit",
      patch: "-old\n+new",
    });

    expect(state.pendingApproval?.requestId).toBe("req_1");
    expect(state.statusText).toBe("等待确认本地修改");
  });

  it("自动连接状态不要求服务地址或令牌输入", () => {
    expect(initialState).not.toHaveProperty("baseUrl");
    expect(initialState).not.toHaveProperty("token");
  });

  it("服务未启动时展示可理解的状态", () => {
    const state = reduce(initialState, {
      type: "connection.status",
      status: "disconnected",
      reason: "SERVICE_UNAVAILABLE",
    });

    expect(state.statusText).toBe("服务未启动");
  });

  it("已登录但没有工作区时允许直接开始聊天", () => {
    const state = reduce(initialState, {
      type: "connection.status",
      status: "disconnected",
      reason: "NO_WORKSPACE",
    });

    expect(state.statusText).toBe("可直接开始聊天");
  });

  it("收到工作区变更事件后保存工作区展示信息", () => {
    const state = reduce(initialState, {
      type: "workspace.changed",
      workspace: { workspaceId: "workspace-1", displayName: "项目", rootFingerprint: "fingerprint" },
    });

    expect(state.workspace?.displayName).toBe("项目");
  });

  it("未登录时不显示已断开", () => {
    const state = reduce({ ...initialState, authenticated: true }, {
      type: "connection.status",
      status: "disconnected",
      reason: "AUTH_REQUIRED",
    });

    expect(state.authenticated).toBe(false);
    expect(state.connection).toBe("未登录");
    expect(state.statusText).toBe("请登录");
  });

  it("登录失效时弹出提示并切回登录", () => {
    const state = reduce({ ...initialState, authenticated: true }, {
      type: "connection.status",
      status: "disconnected",
      reason: "AUTH_EXPIRED",
    });

    expect(state.authenticated).toBe(false);
    expect(state.connection).toBe("未登录");
    expect(state.statusText).toBe("请登录");
    expect(state.notices).toContainEqual(
      expect.objectContaining({
        id: "auth-expired",
        kind: "error",
        title: "登录已失效",
        message: "登录已失效，请重新登录",
      }),
    );
  });

  it("重复收到登录失效只弹一条提示", () => {
    const once = reduce({ ...initialState, authenticated: true }, {
      type: "connection.status",
      status: "disconnected",
      reason: "AUTH_EXPIRED",
    });
    const twice = reduce(once, {
      type: "connection.status",
      status: "disconnected",
      reason: "AUTH_EXPIRED",
    });

    expect(twice.notices.filter((notice) => notice.id === "auth-expired")).toHaveLength(1);
  });

  it("主动退出登录不弹登录失效提示", () => {
    const state = reduce({ ...initialState, authenticated: true }, {
      type: "connection.status",
      status: "disconnected",
      reason: "AUTH_REQUIRED",
    });

    expect(state.authenticated).toBe(false);
    expect(state.notices).toHaveLength(0);
  });

  it("启动重放的登录失效事件不弹提示", () => {
    const state = reduce(initialState, {
      type: "connection.status",
      status: "disconnected",
      reason: "AUTH_EXPIRED",
    });

    expect(state.authenticated).toBe(false);
    expect(state.notices).toHaveLength(0);
  });

  it("未填写登录信息时返回表单提示", () => {
    expect(validateAuthInput("", "")).toBe("请输入邮箱");
    expect(validateAuthInput("user@example.com", "")).toBe("请输入密码");
    expect(validateAuthInput("user@example.com", "123")).toBe("密码至少需要 8 位");
    expect(validateAuthInput("user@example.com", "password123")).toBeNull();
  });

  it("通知可以加入并手动关闭", () => {
    const withNotice = reduce(initialState, {
      type: "ui.notice.add",
      notice: { id: "notice-1", kind: "error", title: "请求失败", message: "邮箱已注册" },
    });
    expect(withNotice.notices).toHaveLength(1);

    const closed = reduce(withNotice, { type: "ui.notice.remove", noticeId: "notice-1" });
    expect(closed.notices).toHaveLength(0);
  });

  it("新建会话时保留已有会话列表", () => {
    const existing = {
      ...initialState,
      conversationId: "conversation-1",
      workspace: { workspaceId: "workspace-1", displayName: "项目", rootFingerprint: "fingerprint" },
      workspaceLocked: true,
      messages: [{ role: "user" as const, parts: [{ type: "markdown" as const, content: "旧消息" }] }],
      conversations: [{ id: "conversation-1", title: "旧会话", updatedAt: "2026-11-19T00:00:00Z", workspaceId: null, workspaceName: null }],
    };

    const state = reduce(existing, { type: "conversation.new" });

    expect(state.conversationId).toBeNull();
    expect(state.workspace).toBeNull();
    expect(state.workspaceLocked).toBe(false);
    expect(state.messages).toHaveLength(0);
    expect(state.conversations).toHaveLength(1);
    expect(state.conversations[0].title).toBe("旧会话");
  });

  it("首条消息发送后锁定工作区上下文", () => {
    const state = reduce(initialState, { type: "conversation.locked" });

    expect(state.workspaceLocked).toBe(true);
  });

  it("删除当前会话时移除列表项并清空当前消息", () => {
    const existing = {
      ...initialState,
      conversationId: "conversation-1",
      workspace: { workspaceId: "workspace-1", displayName: "项目", rootFingerprint: "fingerprint" },
      workspaceLocked: true,
      messages: [{ role: "user" as const, parts: [{ type: "markdown" as const, content: "待删除消息" }] }],
      conversations: [
        { id: "conversation-1", title: "待删除会话", updatedAt: "2026-11-19T00:00:00Z", workspaceId: null, workspaceName: null },
        { id: "conversation-2", title: "保留会话", updatedAt: "2026-11-18T00:00:00Z", workspaceId: null, workspaceName: null },
      ],
    };

    const state = reduce(existing, { type: "conversation.deleted", conversationId: "conversation-1" });

    expect(state.conversationId).toBeNull();
    expect(state.workspace).toBeNull();
    expect(state.workspaceLocked).toBe(false);
    expect(state.messages).toHaveLength(0);
    expect(state.conversations).toHaveLength(1);
    expect(state.conversations[0].id).toBe("conversation-2");
  });

  it("加载本地模型配置并记录当前模型", () => {
    const state = reduce(initialState, {
      type: "models.loaded",
      activeModelId: "model-1",
      models: [{ id: "model-1", name: "DeepSeek", provider: "deepseek", baseUrl: "https://api.deepseek.com/v1", model: "deepseek-chat", contextWindowTokens: 64000 }],
    });

    expect(state.activeModelId).toBe("model-1");
    expect(state.models).toHaveLength(1);
    expect(state.models[0].name).toBe("DeepSeek");
  });

  it("重命名会话时更新列表中的标题", () => {
    const existing = {
      ...initialState,
      conversations: [
        { id: "conversation-1", title: "旧标题", updatedAt: "2026-11-19T00:00:00Z", workspaceId: null, workspaceName: null },
        { id: "conversation-2", title: "保留会话", updatedAt: "2026-11-18T00:00:00Z", workspaceId: null, workspaceName: null },
      ],
    };

    const state = reduce(existing, {
      type: "conversation.renamed",
      conversationId: "conversation-1",
      title: "新标题",
    });

    expect(state.conversations.find((item) => item.id === "conversation-1")?.title).toBe("新标题");
    expect(state.conversations.find((item) => item.id === "conversation-2")?.title).toBe("保留会话");
  });

  it("退出登录时保留当前聊天内容但禁止继续聊天", () => {
    const existing = {
      ...initialState,
      authenticated: true,
      conversationId: "conversation-1",
      messages: [{ role: "user" as const, parts: [{ type: "markdown" as const, content: "保留这条消息" }] }],
      workspace: { workspaceId: "workspace-1", displayName: "项目", rootFingerprint: "fingerprint" },
    };

    const state = reduce(existing, { type: "auth.logged_out" });

    expect(state.authenticated).toBe(false);
    expect(state.conversationId).toBe("conversation-1");
    expect(state.messages).toEqual(existing.messages);
    expect(getChatLockMessage(state.authenticated)).toBe("请先登录后才能继续聊天");
  });

  it("已登录时不阻止聊天", () => {
    expect(getChatLockMessage(true)).toBeNull();
  });

  it("登录成功但没有工作区时显示可直接聊天", () => {
    const state = reduce(initialState, { type: "auth.logged_in" });

    expect(state.authenticated).toBe(true);
    expect(state.connection).toBe("未连接");
    expect(state.statusText).toBe("可直接开始聊天");
  });

  it("登录事件记录账户邮箱，退出时清空", () => {
    const loggedIn = reduce(initialState, { type: "auth.logged_in", email: "bty@example.com" });
    expect(loggedIn.accountEmail).toBe("bty@example.com");

    const loggedOut = reduce(loggedIn, { type: "auth.logged_out" });
    expect(loggedOut.accountEmail).toBeNull();
  });

  it("收到 Agent 进度事件时保存安全摘要", () => {
    const state = reduce(initialState, {
      type: "agent.progress",
      stage: "tool",
      status: "running",
      title: "正在读取工作区文件",
      summary: "读取 src/main.py",
      tool: "workspace.read",
      request_id: "req-1",
    });

    expect(state.progress).toEqual([
      expect.objectContaining({ stage: "tool", status: "running", title: "正在读取工作区文件" }),
    ]);
  });

  it("通过运行事件接收 Agent 进度摘要", () => {
    const state = reduce(initialState, {
      type: "run.event",
      eventName: "agent.progress",
      data: { stage: "analysis", status: "running", title: "正在分析任务", summary: "判断下一步动作" },
    });

    expect(state.progress).toEqual([
      expect.objectContaining({ stage: "analysis", title: "正在分析任务" }),
    ]);
  });

  it("推理增量按步骤累积", () => {
    let state = reduce(initialState, {
      type: "agent.progress",
      stage: "analysis",
      status: "running",
      title: "正在分析任务",
      summary: "",
      step_id: "step-1",
    });
    state = reduce(state, {
      type: "run.event",
      eventName: "assistant.reasoning.delta",
      data: { content: "先看看文件", step_id: "step-1" },
    });
    state = reduce(state, {
      type: "run.event",
      eventName: "assistant.reasoning.delta",
      data: { content: "，再回答", step_id: "step-1" },
    });

    expect(state.progress[0]).toEqual(expect.objectContaining({ stepId: "step-1" }));
    expect(state.reasoning).toEqual({ "step-1": "先看看文件，再回答" });
  });

  it("没有步骤 ID 的推理增量被忽略", () => {
    const state = reduce(initialState, {
      type: "run.event",
      eventName: "assistant.reasoning.delta",
      data: { content: "孤立推理" },
    });

    expect(state.reasoning).toEqual({});
  });

  it("新建会话时清空执行进度", () => {
    const existing = {
      ...initialState,
      progress: [{ stage: "analysis", status: "running", title: "分析中", summary: "" }],
      reasoning: { "step-1": "旧推理" },
    };

    const state = reduce(existing, { type: "conversation.new" });

    expect(state.progress).toEqual([]);
    expect(state.reasoning).toEqual({});
  });

  it("运行开始时显示处理中", () => {
    const state = reduce(initialState, { type: "run.started" });

    expect(state.processing).toBe(true);
  });

  it("运行完成时把本轮进度和推理挂到对应回复上并清空当前进度", () => {
    let state = reduce(initialState, { type: "run.started" });
    state = reduce(state, {
      type: "agent.progress",
      stage: "analysis",
      status: "running",
      title: "正在分析任务",
      summary: "",
      step_id: "step-1",
    });
    state = reduce(state, {
      type: "run.event",
      eventName: "assistant.reasoning.delta",
      data: { content: "先想一想", step_id: "step-1" },
    });
    state = reduce(state, {
      type: "run.event",
      eventName: "assistant.delta",
      data: { content: "第一轮回答" },
    });

    state = reduce(state, {
      type: "run.event",
      eventName: "run.completed",
      data: { content: "第一轮回答" },
    });

    const reply = state.messages[state.messages.length - 1];
    expect(reply.role).toBe("assistant");
    expect(reply.parts).toEqual([{ type: "markdown", content: "第一轮回答" }]);
    expect(reply.progress).toEqual([expect.objectContaining({ title: "正在分析任务", stepId: "step-1" })]);
    expect(reply.reasoning).toEqual({ "step-1": "先想一想" });
    expect(state.progress).toEqual([]);
    expect(state.reasoning).toEqual({});
  });

  it("运行完成时把本轮耗时挂到回复上", () => {
    const nowSpy = vi.spyOn(Date, "now");
    try {
      nowSpy.mockReturnValue(1_000);
      let state = reduce(initialState, { type: "run.started" });
      state = reduce(state, {
        type: "agent.progress",
        stage: "analysis",
        status: "running",
        title: "正在分析任务",
        summary: "",
      });
      state = reduce(state, {
        type: "run.event",
        eventName: "assistant.delta",
        data: { content: "回答" },
      });

      nowSpy.mockReturnValue(4_500);
      state = reduce(state, {
        type: "run.event",
        eventName: "run.completed",
        data: { content: "回答" },
      });

      const reply = state.messages[state.messages.length - 1];
      expect(reply.durationMs).toBe(3500);
      expect(state.runStartedAt).toBeNull();
    } finally {
      nowSpy.mockRestore();
    }
  });

  it("新一轮运行开始时清空上一轮残留的进度", () => {
    const existing = {
      ...initialState,
      progress: [{ stage: "analysis", status: "running", title: "旧节点", summary: "", stepId: "old" }],
      reasoning: { old: "旧推理" },
    };

    const state = reduce(existing, { type: "run.started" });

    expect(state.progress).toEqual([]);
    expect(state.reasoning).toEqual({});
  });

  it("运行失败时把本轮进度挂到已生成的部分回复上", () => {
    let state = reduce(initialState, { type: "run.started" });
    state = reduce(state, {
      type: "agent.progress",
      stage: "analysis",
      status: "running",
      title: "分析与执行",
      summary: "",
      step_id: "step-1",
    });
    state = reduce(state, {
      type: "run.event",
      eventName: "assistant.delta",
      data: { content: "已经生成的部分" },
    });

    state = reduce(state, {
      type: "run.event",
      eventName: "run.failed",
      data: { error: "400" },
    });

    const reply = state.messages[state.messages.length - 1];
    expect(reply.role).toBe("assistant");
    expect(reply.parts).toEqual([{ type: "markdown", content: "已经生成的部分" }]);
    expect(reply.progress).toEqual([expect.objectContaining({ title: "分析与执行" })]);
    expect(state.progress).toEqual([]);
  });

  it("运行失败且没有生成内容时也保留本轮进度", () => {
    let state = reduce(initialState, { type: "run.started" });
    state = reduce(state, {
      type: "agent.progress",
      stage: "analysis",
      status: "running",
      title: "失败前的分析",
      summary: "",
      step_id: "step-1",
    });
    state = reduce(state, {
      type: "run.event",
      eventName: "assistant.reasoning.delta",
      data: { content: "失败前的推理", step_id: "step-1" },
    });

    state = reduce(state, {
      type: "run.event",
      eventName: "run.failed",
      data: { error: "400" },
    });

    const reply = state.messages[state.messages.length - 1];
    expect(reply.role).toBe("assistant");
    expect(reply.progress).toEqual([expect.objectContaining({ title: "失败前的分析" })]);
    expect(reply.reasoning).toEqual({ "step-1": "失败前的推理" });
    expect(state.progress).toEqual([]);
    expect(state.reasoning).toEqual({});
  });

  it("失败运行的进度不会在下一次发送时消失", () => {
    let state = reduce(initialState, { type: "run.started" });
    state = reduce(state, {
      type: "agent.progress",
      stage: "analysis",
      status: "running",
      title: "失败前的分析",
      summary: "",
      step_id: "step-1",
    });
    state = reduce(state, { type: "run.event", eventName: "run.failed", data: { error: "400" } });

    state = reduce(state, {
      type: "message.appended",
      message: { role: "user", parts: [{ type: "markdown", content: "再试一次" }] },
    });
    state = reduce(state, { type: "run.started" });

    expect(state.messages).toEqual([
      expect.objectContaining({ role: "assistant", progress: [expect.objectContaining({ title: "失败前的分析" })] }),
      expect.objectContaining({ role: "user", parts: [{ type: "markdown", content: "再试一次" }] }),
    ]);
  });

  it("运行结束时关闭处理中状态", () => {
    const running = { ...initialState, processing: true };
    const completed = reduce(running, { type: "run.event", eventName: "run.completed", data: { content: "完成" } });
    const failed = reduce(running, { type: "run.event", eventName: "run.failed", data: { error: "失败" } });

    expect(completed.processing).toBe(false);
    expect(failed.processing).toBe(false);
  });

  it("工具被拒绝后保持处理中并等待模型继续回复", () => {
    const running = reduce(initialState, { type: "run.started", runId: "run-1" });
    const rejected = reduce(running, {
      type: "run.event",
      runId: "run-1",
      eventName: "tool.failed",
      data: { status: "rejected", error_message: "用户拒绝修改" },
    });

    expect(rejected.processing).toBe(true);

    const completed = reduce(rejected, {
      type: "run.event",
      runId: "run-1",
      eventName: "run.completed",
      data: { content: "好的，已取消本次操作" },
    });

    expect(completed.processing).toBe(false);
    expect(completed.messages).toEqual([
      expect.objectContaining({ role: "assistant", parts: [{ type: "markdown", content: "好的，已取消本次操作" }] }),
    ]);
  });

  it("收到上下文用量事件时保存压缩状态", () => {
    const state = reduce(initialState, {
      type: "run.event",
      eventName: "run.usage",
      data: {
        input_tokens: 1200,
        output_tokens: 180,
        context_window_tokens: 128000,
        context_usage_ratio: 0.126,
        compression_count: 1,
        compression_applied: true,
      },
    });

    expect(state.contextUsage).toEqual({
      inputTokens: 1200,
      outputTokens: 180,
      contextWindowTokens: 128000,
      contextUsageRatio: 0.126,
      contextUsagePercent: 12.6,
      compressionCount: 1,
      compressionApplied: true,
    });
  });

  it("切换会话后恢复该会话的上下文用量", () => {
    const withConversation = reduce(initialState, {
      type: "conversation.locked",
      conversationId: "conv-a",
    });
    const used = reduce(withConversation, {
      type: "run.event",
      eventName: "run.usage",
      data: {
        input_tokens: 1000,
        output_tokens: 10,
        context_window_tokens: 10000,
        context_usage_ratio: 0.1,
        compression_count: 0,
      },
    });
    expect(used.contextUsage?.contextUsagePercent).toBe(10);

    const switched = reduce(used, { type: "conversation.opened", conversationId: "conv-b", messages: [] });
    expect(switched.contextUsage).toBeNull();

    const reopened = reduce(switched, { type: "conversation.opened", conversationId: "conv-a", messages: [] });
    expect(reopened.contextUsage?.contextUsagePercent).toBe(10);
  });

  it("打开会话时从已持久化的用量恢复", () => {
    const state = reduce(initialState, {
      type: "conversation.opened",
      conversationId: "conv-x",
      messages: [],
      contextUsage: {
        inputTokens: 500,
        outputTokens: 5,
        contextWindowTokens: 5000,
        contextUsageRatio: 0.1,
        contextUsagePercent: 10,
        compressionCount: 0,
        compressionApplied: false,
      },
    });

    expect(state.contextUsage?.contextUsagePercent).toBe(10);
  });

  it("将 AI 增量文本合并到左侧 Agent 消息", () => {
    const first = reduce(initialState, { type: "run.event", eventName: "assistant.delta", data: { content: "第一段" } });
    const second = reduce(first, { type: "run.event", eventName: "assistant.delta", data: { content: "第二段" } });

    expect(second.messages).toEqual([{ role: "assistant", parts: [{ type: "markdown", content: "第一段第二段" }] }]);
  });

  it("最终回复覆盖增量内容而不重复追加消息", () => {
    const streaming = reduce(initialState, { type: "run.event", eventName: "assistant.delta", data: { content: "中间内容" } });
    const completed = reduce(streaming, { type: "run.event", eventName: "run.completed", data: { content: "最终内容" } });

    expect(completed.messages).toEqual([{ role: "assistant", parts: [{ type: "markdown", content: "最终内容" }] }]);
  });

  it("assistant part events build streaming parts", () => {
    let state = reduce(initialState, { type: "run.started", runId: "run-1" });
    state = reduce(state, {
      type: "run.event",
      runId: "run-1",
      eventName: "assistant.part.started",
      data: { index: 0, type: "markdown" },
    });
    state = reduce(state, {
      type: "run.event",
      runId: "run-1",
      eventName: "assistant.part.delta",
      data: { index: 0, content: "你好" },
    });
    state = reduce(state, {
      type: "run.event",
      runId: "run-1",
      eventName: "assistant.part.started",
      data: { index: 1, type: "table" },
    });
    state = reduce(state, {
      type: "run.event",
      runId: "run-1",
      eventName: "assistant.part.completed",
      data: { index: 1, part: { type: "table", columns: ["项"], rows: [["值"]] } },
    });
    state = reduce(state, {
      type: "run.event",
      runId: "run-1",
      eventName: "assistant.part.delta",
      data: { index: 0, content: "世界" },
    });

    const reply = state.messages[state.messages.length - 1];
    expect(reply.role).toBe("assistant");
    expect(reply.parts).toEqual([
      { type: "markdown", content: "你好世界" },
      { type: "table", columns: ["项"], rows: [["值"]] },
    ]);
  });

  it("assistant part started for structured types does not create unrenderable skeletons", () => {
    let state = reduce(initialState, { type: "run.started", runId: "run-1" });
    state = reduce(state, {
      type: "run.event",
      runId: "run-1",
      eventName: "assistant.part.started",
      data: { index: 0, type: "table" },
    });

    expect(state.messages).toHaveLength(0);
  });

  it("run completed with parts finalizes streaming message without duplicate", () => {
    let state = reduce(initialState, { type: "run.started", runId: "run-1" });
    state = reduce(state, {
      type: "run.event",
      runId: "run-1",
      eventName: "assistant.part.started",
      data: { index: 0, type: "markdown" },
    });
    state = reduce(state, {
      type: "run.event",
      runId: "run-1",
      eventName: "assistant.part.delta",
      data: { index: 0, content: "草稿" },
    });
    const parts = [
      { type: "markdown", content: "最终回复" },
      { type: "code", language: "python", content: "print(1)" },
    ];
    state = reduce(state, {
      type: "run.event",
      runId: "run-1",
      eventName: "run.completed",
      data: { parts },
    });

    expect(state.messages).toHaveLength(1);
    expect(state.messages[0]).toEqual(expect.objectContaining({ role: "assistant", parts }));
  });

  it("run completed with content string wraps markdown part", () => {
    const state = reduce(initialState, {
      type: "run.event",
      eventName: "run.completed",
      data: { content: "旧协议回复" },
    });

    expect(state.messages).toEqual([
      { role: "assistant", parts: [{ type: "markdown", content: "旧协议回复" }] },
    ]);
  });

  it("run failed clears parts", () => {
    let state = reduce(initialState, { type: "run.started", runId: "run-1" });
    state = reduce(state, {
      type: "run.event",
      runId: "run-1",
      eventName: "agent.progress",
      data: { stage: "analysis", status: "running", title: "分析任务", summary: "" },
    });
    state = reduce(state, {
      type: "run.event",
      runId: "run-1",
      eventName: "run.failed",
      data: { error: "400" },
    });

    const reply = state.messages[state.messages.length - 1];
    expect(reply.role).toBe("assistant");
    expect(reply.parts).toEqual([]);
    expect(reply.progress).toEqual([expect.objectContaining({ title: "分析任务" })]);
  });

  it("打开历史会话时替换当前上下文并重置运行状态", () => {
    const existing = {
      ...initialState,
      runId: "old-run",
      events: ["旧事件"],
      progress: [{ stage: "old", status: "running", title: "旧进度", summary: "" }],
      processing: true,
      contextUsage: {
        inputTokens: 10,
        outputTokens: 5,
        contextWindowTokens: 100,
        contextUsageRatio: 0.1,
        contextUsagePercent: 10,
        compressionCount: 0,
        compressionApplied: false,
      },
    };

    const state = reduce(existing, {
      type: "conversation.opened",
      conversationId: "conversation-2",
      workspaceId: "workspace-1",
      workspace: { workspaceId: "workspace-1", displayName: "项目", rootFingerprint: "fingerprint" },
      messages: [{ role: "user", parts: [{ type: "markdown", content: "历史消息" }] }],
    });

    expect(state.conversationId).toBe("conversation-2");
    expect(state.conversationWorkspaceId).toBe("workspace-1");
    expect(state.workspace?.displayName).toBe("项目");
    expect(state.workspaceLocked).toBe(true);
    expect(state.messages).toEqual([{ role: "user", parts: [{ type: "markdown", content: "历史消息" }] }]);
    expect(state.runId).toBeNull();
    expect(state.events).toEqual([]);
    expect(state.progress).toEqual([]);
    expect(state.contextUsage).toBeNull();
    expect(state.processing).toBe(false);
    expect(state.statusText).toBe("已加载历史会话");
  });

  it("打开进行中的会话时恢复实时进度与运行标识", () => {
    const state = reduce(initialState, {
      type: "conversation.opened",
      conversationId: "conversation-2",
      runId: "run-live",
      processing: true,
      progress: [{ stage: "command", status: "waiting", title: "等待确认命令", summary: "" }],
      reasoning: { "step-1": "需要先执行命令" },
      messages: [{ role: "user", parts: [{ type: "markdown", content: "运行测试" }] }],
    });

    expect(state.runId).toBe("run-live");
    expect(state.processing).toBe(true);
    expect(state.progress).toHaveLength(1);
    expect(state.reasoning["step-1"]).toBe("需要先执行命令");
  });

  it("忽略不属于当前运行的事件", () => {
    const live = { ...initialState, runId: "run-live" };

    const ignored = reduce(live, {
      type: "run.event",
      runId: "run-other",
      eventName: "agent.progress",
      data: { stage: "command", status: "running", title: "其他会话", summary: "" },
    });
    expect(ignored).toBe(live);

    const applied = reduce(live, {
      type: "run.event",
      runId: "run-live",
      eventName: "agent.progress",
      data: { stage: "command", status: "running", title: "当前会话", summary: "" },
    });
    expect(applied.progress).toHaveLength(1);
  });

  it("追加消息时保留已有消息", () => {
    const existing = { ...initialState, messages: [{ role: "assistant" as const, parts: [{ type: "markdown" as const, content: "已有回复" }] }] };

    const state = reduce(existing, { type: "message.appended", message: { role: "user", parts: [{ type: "markdown", content: "新问题" }] } });

    expect(state.messages).toEqual([
      { role: "assistant", parts: [{ type: "markdown", content: "已有回复" }] },
      { role: "user", parts: [{ type: "markdown", content: "新问题" }] },
    ]);
  });

  it("本地修改处理后清空待确认状态", () => {
    const pending = reduce(initialState, {
      type: "tool.approval_required",
      request_id: "req-1",
      path: "src/main.py",
      operation: "workspace.edit",
      patch: "-old\n+new",
    });

    const state = reduce(pending, { type: "approval.resolved", statusText: "本地修改已应用，Agent 继续运行" });

    expect(state.pendingApproval).toBeNull();
    expect(state.statusText).toBe("本地修改已应用，Agent 继续运行");
  });

  it("切换或新建会话时清空待确认审批", () => {
    const pending = reduce(initialState, {
      type: "tool.approval_required",
      request_id: "req-1",
      path: "src/main.py",
      operation: "workspace.edit",
      patch: "+new",
    });

    expect(reduce(pending, { type: "conversation.new" }).pendingApproval).toBeNull();

    expect(
      reduce(pending, {
        type: "conversation.opened",
        conversationId: "conversation-2",
        messages: [],
      }).pendingApproval,
    ).toBeNull();

    expect(
      reduce(
        { ...pending, conversationId: "conversation-1" },
        { type: "conversation.deleted", conversationId: "conversation-1" },
      ).pendingApproval,
    ).toBeNull();
  });

  it("收到命令审批请求时保留命令、目录、超时与沙箱", () => {
    const state = reduce(initialState, {
      type: "tool.approval_required",
      request_id: "req-exec",
      path: ".",
      operation: "workspace.exec",
      patch: "",
      command: "npm test",
      cwd: "desktop",
      timeout_ms: 5000,
      sandbox: "seatbelt",
    });

    expect(state.pendingApproval).toMatchObject({
      requestId: "req-exec",
      operation: "workspace.exec",
      command: "npm test",
      cwd: "desktop",
      timeoutMs: 5000,
      sandbox: "seatbelt",
    });
    expect(state.statusText).toBe("等待确认命令执行");
  });

  it("命令进度保留命令、退出码与输出", () => {
    const state = reduce(initialState, {
      type: "agent.progress",
      stage: "command",
      status: "succeeded",
      title: "命令执行完成",
      summary: "退出码 0",
      command: "echo hello",
      exit_code: 0,
      output: "hello\n",
    });

    expect(state.progress[0]).toMatchObject({
      command: "echo hello",
      exitCode: 0,
      output: "hello\n",
    });
  });

  it("会话技能在列表中禁用后自动移除", () => {
    const selected = reduce(initialState, { type: "skills.selection", slugs: ["pdf-tools"] });
    expect(selected.skillSlugs).toEqual(["pdf-tools"]);

    const skill = {
      slug: "pdf-tools",
      name: "PDF 工具",
      description: "",
      version: null,
      source: "skillhub",
      installedAt: "2026-11-20T00:00:00Z",
    };

    expect(reduce(selected, {
      type: "skills.loaded",
      skills: [{ ...skill, enabled: false }],
    }).skillSlugs).toEqual([]);

    expect(reduce(selected, {
      type: "skills.loaded",
      skills: [{ ...skill, enabled: true }],
    }).skillSlugs).toEqual(["pdf-tools"]);
  });

  it("打开会话时恢复该会话使用的技能，新建会话时默认全部关闭", () => {
    const opened = reduce(initialState, {
      type: "conversation.opened",
      conversationId: "conv-1",
      workspaceId: null,
      workspace: null,
      messages: [],
      skillSlugs: ["pdf-tools", "dev-god"],
    });
    expect(opened.skillSlugs).toEqual(["pdf-tools", "dev-god"]);

    expect(reduce(opened, { type: "conversation.new" }).skillSlugs).toEqual([]);
  });

  it("连接器从列表消失后自动移除已勾选名字", () => {
    const selected = reduce(initialState, { type: "connectors.selection", names: ["搜索", "旧连接器"] });
    expect(selected.connectorNames).toEqual(["搜索", "旧连接器"]);

    expect(reduce(selected, {
      type: "connectors.loaded",
      connectors: [{ name: "搜索", url: "http://127.0.0.1:3000/mcp" }],
    }).connectorNames).toEqual(["搜索"]);
  });

  it("连接器勾选事件写入当前会话选择", () => {
    const state = reduce(initialState, { type: "connectors.selection", names: ["搜索"] });
    expect(state.connectorNames).toEqual(["搜索"]);
  });

  it("连接器停止或未运行时自动移除 ID 选择", () => {
    const selected = reduce(initialState, { type: "connectors.selection", ids: ["remote-1", "closed-1"] });
    const loaded = reduce(selected, {
      type: "connectors.loaded",
      connectors: [
        { id: "remote-1", name: "搜索", status: "running" },
        { id: "closed-1", name: "本地", status: "closed" },
      ],
    });
    expect(loaded.connectorIds).toEqual(["remote-1"]);
    expect(reduce(loaded, { type: "connector.status", connectorId: "remote-1", status: "stopping" }).connectorIds).toEqual([]);
  });

  it("打开会话时恢复该会话勾选的连接器，未保存选择时回空", () => {
    const opened = reduce(initialState, {
      type: "conversation.opened",
      conversationId: "conv-1",
      workspaceId: null,
      workspace: null,
      messages: [],
      connectorNames: ["搜索"],
    });
    expect(opened.connectorNames).toEqual(["搜索"]);

    const openedWithout = reduce(opened, {
      type: "conversation.opened",
      conversationId: "conv-2",
      workspaceId: null,
      workspace: null,
      messages: [],
    });
    expect(openedWithout.connectorNames).toEqual([]);
  });

  it("退出登录时清空连接器勾选", () => {
    const selected = reduce(initialState, { type: "connectors.selection", names: ["搜索"] });
    expect(reduce(selected, { type: "auth.logged_out" }).connectorNames).toEqual([]);
  });

  it("agent.progress 保留工具来源与错误字段", () => {
    const state = reduce(initialState, {
      type: "agent.progress",
      stage: "mcp",
      status: "failed",
      title: "MCP 调用失败",
      summary: "返回数据过大",
      source: "mcp",
      connector_id: "mcp-1",
      connector_name: "lanhu-mcp",
      transport: "streamable-http",
      tool: "analyze_design",
      duration_ms: 8420,
      error_code: "MCP_SSE_EVENT_TOO_LARGE",
      retryable: false,
    });
    const item = state.progress.at(-1)!;
    expect(item).toMatchObject({
      source: "mcp",
      connectorId: "mcp-1",
      connectorName: "lanhu-mcp",
      transport: "streamable-http",
      durationMs: 8420,
      errorCode: "MCP_SSE_EVENT_TOO_LARGE",
      retryable: false,
    });
  });

  it("tool.started 和 tool.succeeded 不改变状态文案", () => {
    const running = reduce(initialState, { type: "run.started", runId: "run-1" });
    const started = reduce(running, {
      type: "run.event",
      runId: "run-1",
      eventName: "tool.started",
      data: { source: "mcp" },
    });
    expect(started.statusText).toBe(running.statusText);
    expect(started.events).toEqual(running.events);

    const succeeded = reduce(running, {
      type: "run.event",
      runId: "run-1",
      eventName: "tool.succeeded",
      data: { source: "mcp" },
    });
    expect(succeeded.statusText).toBe(running.statusText);
    expect(succeeded.events).toEqual(running.events);
  });

  it("外部工具失败不改变状态文案", () => {
    const running = reduce(initialState, { type: "run.started", runId: "run-1" });
    const failed = reduce(running, {
      type: "run.event",
      runId: "run-1",
      eventName: "tool.failed",
      data: { source: "mcp", error_code: "MCP_TIMEOUT" },
    });
    expect(failed.statusText).toBe(running.statusText);
    expect(failed.events).toEqual(running.events);
  });

  it("历史时间线进度映射保留工具来源与错误字段", () => {
    const mapped = timelineProgress({
      run_id: "run-1",
      status: "failed",
      parts: [],
      reasoning: {},
      progress: [
        {
          stage: "mcp",
          status: "failed",
          title: "MCP 调用失败",
          summary: "返回数据过大",
          source: "mcp",
          connector_id: "mcp-1",
          connector_name: "lanhu-mcp",
          transport: "streamable-http",
          tool: "analyze_design",
          duration_ms: 8420,
          error_code: "MCP_SSE_EVENT_TOO_LARGE",
          retryable: false,
        },
      ],
    });
    expect(mapped[0]).toMatchObject({
      source: "mcp",
      connectorId: "mcp-1",
      connectorName: "lanhu-mcp",
      transport: "streamable-http",
      durationMs: 8420,
      errorCode: "MCP_SSE_EVENT_TOO_LARGE",
      retryable: false,
    });
  });
});
