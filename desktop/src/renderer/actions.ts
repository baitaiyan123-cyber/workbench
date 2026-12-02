import { useCallback } from "react";

import { isUuid } from "../main/conversation-id";
import { getChatLockMessage, type ChatMessage, type ContextUsage, type ConversationView, type ProgressItem } from "./state";
import { useAppState, useDispatch, useNotify } from "./store";
import type { CollaborationProgress, CollaborationState, CollaborationTask, ConnectorHeaderInput, ConnectorView, ConversationTimeline, MessagePart, ModelView, SkillImportResult, SkillView, TimelineRun } from "./types";
import { useUi } from "./overlay";

export type McpConfigDiagnostic = {
  path: string;
  message: string;
  severity: "error" | "warning";
  line?: number;
  column?: number;
};

export type McpConfigService = {
  id?: string;
  name: string;
  source?: "remote" | "package";
  transport?: "streamable-http" | "sse" | "stdio";
  command?: string;
  args?: string[];
  desiredEnabled?: boolean;
  status?: ConnectorView["status"];
  toolCount?: number;
  lastError?: string;
  remote?: { url: string; path?: string };
  package?: ConnectorView["package"];
  runtime?: Record<string, unknown> | null;
};

export type McpConfigResponse = {
  path: string;
  source: string;
  diagnostics: McpConfigDiagnostic[];
  services: McpConfigService[];
  mtimeMs: number | null;
};

type McpConfigApi = {
  getMcpConfig: () => Promise<McpConfigResponse>;
  saveMcpConfig: (input: { source: string }) => Promise<Pick<McpConfigResponse, "diagnostics" | "services" | "mtimeMs">>;
  testMcpService: (name: string) => Promise<McpConfigService>;
  enableMcpService: (name: string) => Promise<ConnectorView[]>;
  disableMcpService: (name: string) => Promise<ConnectorView[]>;
  importMcpConfig: () => Promise<McpConfigResponse>;
  exportMcpConfig: (input: { source: string }) => Promise<unknown>;
};

function mcpConfigApi(): Partial<McpConfigApi> {
  return window.agentDesktop as unknown as Partial<McpConfigApi>;
}

export type SendCallbacks = {
  onAccepted?: () => void;
  onFailure?: () => void;
};

function storedContextUsage(conversation: {
  last_input_tokens: number;
  last_output_tokens: number;
  context_window_tokens: number;
  context_usage_ratio: number;
  compression_count: number;
}): ContextUsage | null {
  if (!conversation.context_window_tokens) return null;
  const ratio = Math.min(1, Math.max(0, conversation.context_usage_ratio));
  return {
    inputTokens: conversation.last_input_tokens,
    outputTokens: conversation.last_output_tokens,
    contextWindowTokens: conversation.context_window_tokens,
    contextUsageRatio: ratio,
    contextUsagePercent: Math.round(ratio * 1000) / 10,
    compressionCount: conversation.compression_count,
    compressionApplied: false,
  };
}

type StoredMessage = {
  id: string;
  run_id: string | null;
  role: "user" | "assistant" | "system";
  parts: MessagePart[];
};

export function timelineProgress(run: TimelineRun): ProgressItem[] {
  return run.progress.map((item) => ({
    stage: item.stage,
    status: item.status,
    title: item.title,
    summary: item.summary,
    ...(item.tool ? { tool: item.tool } : {}),
    ...(item.request_id ? { requestId: item.request_id } : {}),
    ...(item.step_id ? { stepId: item.step_id } : {}),
    ...(item.result_id ? { resultId: item.result_id } : {}),
    ...(typeof item.result_chars === "number" ? { resultChars: item.result_chars } : {}),
    ...(typeof item.command === "string" ? { command: item.command } : {}),
    ...(typeof item.exit_code === "number" ? { exitCode: item.exit_code } : {}),
    ...(typeof item.output === "string" ? { output: item.output } : {}),
    ...(item.source ? { source: item.source } : {}),
    ...(item.connector_id ? { connectorId: item.connector_id } : {}),
    ...(item.connector_name ? { connectorName: item.connector_name } : {}),
    ...(item.transport ? { transport: item.transport } : {}),
    ...(typeof item.duration_ms === "number" ? { durationMs: item.duration_ms } : {}),
    ...(item.error_code ? { errorCode: item.error_code } : {}),
    ...(typeof item.retryable === "boolean" ? { retryable: item.retryable } : {}),
  }));
}

type TimelineCollaborationProgress = {
  stage?: string;
  status?: string;
  title?: string;
  summary?: string;
  tool?: string | null;
  duration_ms?: number | null;
};

type TimelineCollaborationTask = CollaborationTask & {
  latest_progress?: TimelineCollaborationProgress | null;
  recent_progress?: TimelineCollaborationProgress[];
  tool_count?: number;
};

function normalizeCollaborationProgress(item: TimelineCollaborationProgress): CollaborationProgress {
  return {
    stage: String(item.stage ?? ""),
    status: String(item.status ?? ""),
    title: String(item.title ?? ""),
    summary: String(item.summary ?? ""),
    ...(typeof item.tool === "string" ? { tool: item.tool } : {}),
    ...(typeof item.duration_ms === "number" ? { durationMs: Math.max(0, item.duration_ms) } : {}),
  };
}

export function normalizeCollaboration(collaboration: CollaborationState | null | undefined): CollaborationState | null {
  if (!collaboration) return null;
  return {
    ...collaboration,
    tasks: collaboration.tasks.map((task) => {
      const timelineTask = task as TimelineCollaborationTask;
      return {
        ...task,
        ...(timelineTask.latest_progress ? { latestProgress: normalizeCollaborationProgress(timelineTask.latest_progress) } : {}),
        ...(Array.isArray(timelineTask.recent_progress)
          ? { recentProgress: timelineTask.recent_progress.map(normalizeCollaborationProgress).slice(-3) }
          : {}),
        ...(typeof timelineTask.tool_count === "number" ? { toolCount: Math.max(0, timelineTask.tool_count) } : {}),
      };
    }),
  };
}

const ACTIVE_RUN_STATUSES = new Set(["pending", "running", "waiting_for_tool", "waiting_for_approval"]);

export function findActiveParentRun(runs: TimelineRun[]): TimelineRun | undefined {
  return [...runs].reverse().find((run) => !run.parent_run_id && ACTIVE_RUN_STATUSES.has(run.status));
}

export function buildConversationMessages(
  messages: StoredMessage[],
  timeline: ConversationTimeline,
  liveRunId?: string,
): ChatMessage[] {
  const runs = new Map(timeline.runs.map((run) => [run.run_id, run]));
  const assistantRuns = new Set(
    messages
      .filter((message) => message.role === "assistant" && message.run_id)
      .map((message) => message.run_id),
  );
  const result: ChatMessage[] = [];
  for (const message of messages) {
    if (message.role !== "user" && message.role !== "assistant" && message.role !== "system") continue;
    const run = message.run_id ? runs.get(message.run_id) : undefined;
    const isLive = Boolean(run && run.run_id === liveRunId);
    const runProgress = run ? timelineProgress(run) : [];
    const progress = run && message.role === "assistant" && !isLive ? runProgress : [];
    const reasoning = run?.reasoning ?? {};
    const durationMs = typeof run?.duration_ms === "number" ? run.duration_ms : undefined;
    const collaboration = message.role === "assistant" ? run?.collaboration : undefined;
    result.push({
      role: message.role,
      parts: message.parts,
      ...(run ? { runId: run.run_id } : {}),
      ...(collaboration ? { collaboration } : {}),
      ...(progress.length
        ? { progress, reasoning, ...(durationMs !== undefined ? { durationMs } : {}) }
        : {}),
    });
    if (message.role === "user" && run && !assistantRuns.has(run.run_id) && (run.parts.length || runProgress.length)) {
      result.push({
        role: "assistant",
        parts: run.parts,
        runId: run.run_id,
        ...(run.collaboration ? { collaboration: run.collaboration } : {}),
        ...(!isLive && runProgress.length
          ? { progress: runProgress, reasoning, ...(durationMs !== undefined ? { durationMs } : {}) }
          : {}),
      });
    }
  }
  return result;
}

export function useDesktopActions() {
  const state = useAppState();
  const dispatch = useDispatch();
  const notify = useNotify();
  const { openModelDialog } = useUi();

  const getActiveModel = (): ModelView | null =>
    state.models.find((model) => model.id === state.activeModelId) ?? null;

  const refreshConversations = useCallback(async (): Promise<void> => {
    const conversations = await window.agentDesktop.listConversations();
    const views: ConversationView[] = await Promise.all(conversations.map(async (conversation) => {
      const workspace = conversation.workspace_id
        ? await window.agentDesktop.getWorkspaceById(conversation.workspace_id)
        : null;
      return {
        id: conversation.id,
        title: conversation.title,
        updatedAt: conversation.updated_at,
        workspaceId: conversation.workspace_id,
        workspaceName: workspace?.displayName ?? null,
        contextUsage: storedContextUsage(conversation),
      };
    }));
    dispatch({ type: "conversation.list", conversations: views });
  }, [dispatch]);

  const refreshConversationsSafely = useCallback(() => {
    void refreshConversations().catch((error) => {
      notify("error", "加载会话失败", error instanceof Error ? error.message : "无法加载历史会话");
    });
  }, [notify, refreshConversations]);

  const authenticate = async (path: "login" | "register", email: string, password: string): Promise<void> => {
    try {
      const user = path === "login"
        ? await window.agentDesktop.login({ email, password })
        : await window.agentDesktop.register({ email, password });
      dispatch({ type: "auth.logged_in", email: user.email });
      if (state.workspace?.workspaceId) await window.agentDesktop.activateWorkspace(state.workspace.workspaceId);
      refreshConversationsSafely();
    } catch (error) {
      notify(
        "error",
        path === "login" ? "登录失败" : "注册失败",
        error instanceof Error ? error.message.replace(/^(登录|注册)失败：?/, "") : "服务请求失败",
      );
    }
  };

  const logout = async (): Promise<void> => {
    try {
      await window.agentDesktop.logout();
      dispatch({ type: "auth.logged_out" });
    } catch (error) {
      notify("error", "退出失败", error instanceof Error ? error.message : "退出登录失败");
    }
  };

  const cancelRun = async (): Promise<void> => {
    const runId = state.runId;
    if (!runId) return;
    try {
      await window.agentDesktop.cancelRun(runId);
      dispatch({ type: "run.event", runId, eventName: "run.cancelled", data: { reason: "user_cancelled" } });
    } catch (error) {
      notify("error", "停止失败", error instanceof Error ? error.message : "无法停止当前任务");
    }
  };

  const chooseWorkspace = async (): Promise<void> => {
    try {
      const workspace = await window.agentDesktop.chooseWorkspace();
      if (workspace) dispatch({ type: "workspace.changed", workspace });
    } catch (error) {
      notify("error", "选择文件夹失败", error instanceof Error ? error.message : "无法选择本地文件夹");
    }
  };

  const newConversation = async (): Promise<void> => {
    await window.agentDesktop.activateWorkspace(null);
    dispatch({ type: "conversation.new" });
  };

  const openConversation = async (conversationId: string): Promise<void> => {
    try {
      const [messages, timeline, storedSkills, storedConnectors] = await Promise.all([
        window.agentDesktop.getConversationMessages(conversationId),
        window.agentDesktop.getConversationTimeline(conversationId).catch(() => ({ runs: [] })),
        window.agentDesktop.getSkillSelection(conversationId).catch(() => []),
        window.agentDesktop.getConnectorSelection(conversationId).catch(() => []),
      ]);
      const skillSlugs = Array.isArray(storedSkills)
        ? storedSkills.filter((slug) => state.skills.some((skill) => skill.slug === slug && skill.enabled))
        : [];
      const connectorIds = Array.isArray(storedConnectors)
        ? storedConnectors.filter((id) => state.connectors.some((connector) => connector.id === id && connector.status === "running"))
        : [];
      const conversation = state.conversations.find((item) => item.id === conversationId);
      const workspace = conversation?.workspaceId
        ? await window.agentDesktop.getWorkspaceById(conversation.workspaceId)
        : null;
      await window.agentDesktop.activateWorkspace(conversation?.workspaceId ?? null);
      const liveRun = findActiveParentRun(timeline.runs);
      const collaboration = normalizeCollaboration([...timeline.runs]
        .reverse()
        .find((run) => !run.parent_run_id && run.collaboration)?.collaboration);
      dispatch({
        type: "conversation.opened",
        conversationId,
        workspaceId: conversation?.workspaceId ?? null,
        workspace,
        workspaceUnavailable: Boolean(conversation?.workspaceId && !workspace),
        messages: buildConversationMessages(messages, timeline, liveRun?.run_id),
        skillSlugs,
        connectorIds,
        ...(conversation?.contextUsage ? { contextUsage: conversation.contextUsage } : {}),
        ...(liveRun
          ? {
              runId: liveRun.run_id,
              progress: timelineProgress(liveRun),
              reasoning: liveRun.reasoning,
            }
          : {}),
        ...(collaboration ? { collaboration } : {}),
      });
      if (liveRun) {
        const activeRunIds = [...timeline.runs]
          .filter((run) => ACTIVE_RUN_STATUSES.has(run.status))
          .reverse()
          .map((run) => run.run_id);
        const approval = await (async () => {
          for (const activeRunId of [liveRun.run_id, ...activeRunIds.filter((id) => id !== liveRun.run_id)]) {
            const pending = await window.agentDesktop.getPendingApproval(activeRunId).catch(() => null);
            if (pending) return pending;
          }
          return null;
        })();
        if (approval) dispatch(approval);
      }
    } catch (error) {
      notify("error", "加载会话失败", error instanceof Error ? error.message : "无法加载历史会话");
    }
  };

  const renameConversation = async (conversationId: string, title: string): Promise<void> => {
    try {
      await window.agentDesktop.renameConversation(conversationId, title);
      dispatch({ type: "conversation.renamed", conversationId, title });
    } catch (error) {
      notify("error", "重命名失败", error instanceof Error ? error.message : "无法重命名会话");
    }
  };

  const deleteConversation = async (conversationId: string): Promise<void> => {
    try {
      await window.agentDesktop.deleteConversation(conversationId);
      dispatch({ type: "conversation.deleted", conversationId });
    } catch (error) {
      notify("error", "删除会话失败", error instanceof Error ? error.message : "无法删除会话");
    }
  };

  const send = async (raw: string, callbacks: SendCallbacks = {}): Promise<void> => {
    const lockMessage = getChatLockMessage(state.authenticated);
    if (lockMessage) {
      notify("warning", "无法发送", lockMessage);
      return;
    }
    const content = raw.trim();
    if (!content) return;
    if (!getActiveModel()) {
      openModelDialog(null);
      notify("warning", "请先配置模型", "发送消息前请先配置一个模型");
      return;
    }
    const isNewConversation = !isUuid(state.conversationId);
    let conversationAssigned = false;
    try {
      if (isNewConversation) dispatch({ type: "conversation.locked" });
      let conversationId = state.conversationId;
      if (!conversationId || !isUuid(conversationId)) {
        const created = await window.agentDesktop.ensureConversation(state.workspace?.workspaceId ?? null);
        if (!isUuid(created)) throw new Error("服务未返回有效的会话 ID，请重试");
        conversationId = created;
        conversationAssigned = true;
        dispatch({
          type: "conversation.locked",
          conversationId,
          workspaceId: state.workspace?.workspaceId ?? null,
        });
      }
      dispatch({ type: "message.appended", message: { role: "user", parts: [{ type: "markdown", content }] } });
      dispatch({ type: "run.started" });
      callbacks.onAccepted?.();
      await refreshConversations();
      const run = await window.agentDesktop.sendMessage({
        conversationId,
        content,
        executionMode: state.executionMode,
        ...(state.skillSlugs.length ? { skillSlugs: state.skillSlugs } : {}),
        ...(state.connectorIds.length ? { connectorIds: state.connectorIds } : {}),
      });
      await refreshConversations();
      dispatch({ type: "run.started", runId: run.id });
      await window.agentDesktop.subscribeRun(run.id);
    } catch (error) {
      if (isNewConversation && !conversationAssigned) dispatch({ type: "conversation.unlocked" });
      dispatch({ type: "run.failed", error: error instanceof Error ? error.message : "服务请求失败" });
      notify("error", "发送失败", error instanceof Error ? error.message : "服务请求失败");
      callbacks.onFailure?.();
    }
  };

  const approveChange = async (): Promise<void> => {
    if (!state.pendingApproval) return;
    const isExec = state.pendingApproval.operation === "workspace.exec";
    try {
      await window.agentDesktop.approveWorkspaceChange(state.pendingApproval.requestId);
      dispatch({
        type: "approval.resolved",
        statusText: isExec ? "命令已开始执行，Agent 继续运行" : "本地修改已应用，Agent 继续运行",
      });
    } catch (error) {
      notify("error", isExec ? "执行命令失败" : "应用修改失败", error instanceof Error ? error.message : "工作区操作失败");
    }
  };

  const rejectChange = async (): Promise<void> => {
    if (!state.pendingApproval) return;
    const isExec = state.pendingApproval.operation === "workspace.exec";
    try {
      await window.agentDesktop.rejectWorkspaceChange(state.pendingApproval.requestId);
      dispatch({
        type: "approval.resolved",
        statusText: isExec ? "已拒绝命令执行，Agent 正在继续处理" : "已拒绝本地修改，Agent 正在继续处理",
      });
    } catch (error) {
      notify("error", "操作失败", error instanceof Error ? error.message : "无法拒绝本地修改");
    }
  };

  const activateModel = async (modelId: string | null): Promise<boolean> => {
    try {
      const list = await window.agentDesktop.activateModel(modelId);
      dispatch({ type: "models.loaded", ...list });
      return true;
    } catch (error) {
      notify("error", "切换模型失败", error instanceof Error ? error.message : "无法切换模型");
      return false;
    }
  };

  const deleteModel = async (modelId: string, modelName: string): Promise<boolean> => {
    if (modelId === state.activeModelId) {
      notify("warning", "无法删除模型", "正在使用的模型无法删除，请先切换到其他模型");
      return false;
    }
    try {
      const list = await window.agentDesktop.deleteModel(modelId);
      dispatch({ type: "models.loaded", ...list });
      notify("success", "模型已删除", `已移除模型“${modelName}”`);
      return true;
    } catch (error) {
      notify("error", "删除模型失败", error instanceof Error ? error.message : "无法删除模型");
      return false;
    }
  };

  const refreshSkills = useCallback(async (): Promise<SkillView[]> => {
    const skills = await window.agentDesktop.listInstalledSkills();
    dispatch({ type: "skills.loaded", skills });
    return skills;
  }, [dispatch]);

  const persistSkillSelection = async (slugs: string[]): Promise<void> => {
    dispatch({ type: "skills.selection", slugs });
    const conversationId = state.conversationId;
    if (!isUuid(conversationId)) return;
    try {
      await window.agentDesktop.setSkillSelection(conversationId, slugs);
    } catch (error) {
      notify("error", "保存技能选择失败", error instanceof Error ? error.message : "无法保存当前会话的技能选择");
    }
  };

  const toggleConversationSkill = (slug: string): Promise<void> =>
    persistSkillSelection(
      state.skillSlugs.includes(slug)
        ? state.skillSlugs.filter((item) => item !== slug)
        : [...state.skillSlugs, slug],
    );

  const refreshConnectors = useCallback(async (): Promise<ConnectorView[]> => {
    const connectors = await window.agentDesktop.listConnectors();
    dispatch({ type: "connectors.loaded", connectors });
    return connectors;
  }, [dispatch]);

  const getMcpConfig = useCallback(async (): Promise<McpConfigResponse> => {
    const loader = mcpConfigApi().getMcpConfig;
    if (!loader) {
      return { path: "mcp.json", source: '{\n  "mcpServers": {}\n}\n', diagnostics: [], services: [], mtimeMs: null };
    }
    try {
      return await loader();
    } catch (error) {
      notify("error", "加载 MCP 配置失败", error instanceof Error ? error.message : "无法加载 mcp.json");
      throw error;
    }
  }, [notify]);

  const saveMcpConfig = useCallback(async (source: string): Promise<Pick<McpConfigResponse, "diagnostics" | "services" | "mtimeMs"> | null> => {
    const saver = mcpConfigApi().saveMcpConfig;
    if (!saver) {
      notify("error", "保存 MCP 配置失败", "当前桌面端不支持 mcp.json 配置");
      return null;
    }
    try {
      const result = await saver({ source });
      await refreshConnectors().catch(() => undefined);
      return result;
    } catch (error) {
      notify("error", "保存 MCP 配置失败", error instanceof Error ? error.message : "无法保存 mcp.json");
      return null;
    }
  }, [notify, refreshConnectors]);

  const testMcpService = useCallback(async (name: string): Promise<McpConfigService | null> => {
    const tester = mcpConfigApi().testMcpService;
    if (!tester) {
      notify("error", "测试 MCP 连接失败", "当前桌面端不支持 MCP 配置测试");
      return null;
    }
    try {
      return await tester(name);
    } catch (error) {
      notify("error", "测试 MCP 连接失败", error instanceof Error ? error.message : "无法连接 MCP 服务");
      return null;
    }
  }, [notify]);

  const setMcpServiceEnabled = useCallback(async (name: string, enabled: boolean): Promise<ConnectorView[] | null> => {
    const toggle = enabled ? mcpConfigApi().enableMcpService : mcpConfigApi().disableMcpService;
    if (!toggle) {
      notify("error", enabled ? "启用 MCP 失败" : "停止 MCP 失败", "当前桌面端不支持 MCP 运行控制");
      return null;
    }
    try {
      const connectors = await toggle(name);
      dispatch({ type: "connectors.loaded", connectors });
      return connectors;
    } catch (error) {
      notify("error", enabled ? "启用 MCP 失败" : "停止 MCP 失败", error instanceof Error ? error.message : "无法更新 MCP 服务状态");
      return null;
    }
  }, [dispatch, notify]);

  const importMcpConfig = useCallback(async (): Promise<McpConfigResponse | null> => {
    const importer = mcpConfigApi().importMcpConfig;
    if (!importer) {
      notify("error", "导入 MCP 配置失败", "当前桌面端不支持导入 mcp.json");
      return null;
    }
    try {
      return await importer();
    } catch (error) {
      notify("error", "导入 MCP 配置失败", error instanceof Error ? error.message : "无法导入 MCP 配置");
      return null;
    }
  }, [notify]);

  const exportMcpConfig = useCallback(async (source: string): Promise<boolean> => {
    const exporter = mcpConfigApi().exportMcpConfig;
    if (!exporter) {
      notify("error", "导出 MCP 配置失败", "当前桌面端不支持导出 mcp.json");
      return false;
    }
    try {
      await exporter({ source });
      return true;
    } catch (error) {
      notify("error", "导出 MCP 配置失败", error instanceof Error ? error.message : "无法导出 MCP 配置");
      return false;
    }
  }, [notify]);

  const persistConnectorSelection = async (ids: string[]): Promise<void> => {
    dispatch({ type: "connectors.selection", ids });
    const conversationId = state.conversationId;
    if (!isUuid(conversationId)) return;
    try {
      await window.agentDesktop.setConnectorSelection(conversationId, ids);
    } catch (error) {
      notify("error", "保存连接器选择失败", error instanceof Error ? error.message : "无法保存当前会话的连接器选择");
    }
  };

  const toggleConversationConnector = (id: string): Promise<void> =>
    persistConnectorSelection(
      state.connectorIds.includes(id)
        ? state.connectorIds.filter((item) => item !== id)
        : [...state.connectorIds, id],
    );

  const addConnector = async (input: { name: string; url: string; transport?: "streamable-http" | "sse"; path?: string; token?: string; headers?: ConnectorHeaderInput[] }): Promise<boolean> => {
    try {
      const connectors = await window.agentDesktop.addConnector(input);
      dispatch({ type: "connectors.loaded", connectors });
      return true;
    } catch (error) {
      notify("error", "添加连接器失败", error instanceof Error ? error.message : "无法添加该连接器");
      return false;
    }
  };

  const updateConnector = async (id: string, input: { name: string; url: string; transport?: "streamable-http" | "sse"; path?: string; token?: string; headers?: ConnectorHeaderInput[] }): Promise<boolean> => {
    try {
      const connectors = await window.agentDesktop.updateConnector(id, input);
      dispatch({ type: "connectors.loaded", connectors });
      return true;
    } catch (error) {
      notify("error", "更新连接器失败", error instanceof Error ? error.message : "无法更新该连接器");
      return false;
    }
  };

  const removeConnector = async (id: string): Promise<boolean> => {
    try {
      const connectors = await window.agentDesktop.removeConnector(id);
      dispatch({ type: "connectors.loaded", connectors });
      return true;
    } catch (error) {
      notify("error", "删除连接器失败", error instanceof Error ? error.message : "无法删除该连接器");
      return false;
    }
  };

  const enableConnector = async (id: string): Promise<boolean> => {
    dispatch({ type: "connector.status", connectorId: id, status: "installing" });
    try {
      const connectors = await window.agentDesktop.enableConnector(id);
      dispatch({ type: "connectors.loaded", connectors });
      return true;
    } catch (error) {
      await refreshConnectors().catch(() => undefined);
      notify("error", "开启连接器失败", error instanceof Error ? error.message : "无法开启该连接器");
      return false;
    }
  };

  const disableConnector = async (id: string): Promise<boolean> => {
    try {
      const connectors = await window.agentDesktop.disableConnector(id);
      dispatch({ type: "connectors.loaded", connectors });
      return true;
    } catch (error) {
      notify("error", "停止连接器失败", error instanceof Error ? error.message : "无法停止该连接器");
      return false;
    }
  };

  const importConnectorPackage = async (): Promise<{ analysisId: string; analysis: import("./types").ConnectorPackageAnalysis } | null> => {
    try {
      const result = await window.agentDesktop.importConnectorPackage();
      if (!result.analysisId || !result.analysis) return null;
      return result as { analysisId: string; analysis: import("./types").ConnectorPackageAnalysis };
    } catch (error) {
      throw error instanceof Error ? error : new Error("无法分析连接器代码包");
    }
  };

  const confirmConnectorImport = async (input: { analysisId: string; name: string; candidate: import("./types").ConnectorPackageCandidate; env?: Record<string, string>; envMeta?: import("./types").ConnectorPackageEnvField[] }): Promise<boolean> => {
    try {
      await window.agentDesktop.confirmConnectorImport(input);
      await refreshConnectors();
      return true;
    } catch (error) {
      notify("error", "保存连接器失败", error instanceof Error ? error.message : "无法保存本地连接器");
      return false;
    }
  };

  const loadConnectorLogs = async (id: string): Promise<string[]> => {
    try {
      return await window.agentDesktop.getConnectorLogs(id);
    } catch (error) {
      notify("error", "读取日志失败", error instanceof Error ? error.message : "无法读取连接器日志");
      return [];
    }
  };

  const installSkill = async (slug: string, name: string): Promise<boolean> => {
    try {
      const skills = await window.agentDesktop.installSkill(slug);
      dispatch({ type: "skills.loaded", skills });
      notify("success", "技能已安装", `已安装技能“${name}”`);
      return true;
    } catch (error) {
      notify("error", "安装技能失败", error instanceof Error ? error.message : "无法安装该技能");
      return false;
    }
  };

  const toggleSkill = async (slug: string, enabled: boolean): Promise<boolean> => {
    try {
      const skills = await window.agentDesktop.setSkillEnabled(slug, enabled);
      dispatch({ type: "skills.loaded", skills });
      if (!enabled && state.skillSlugs.includes(slug)) {
        await persistSkillSelection(state.skillSlugs.filter((item) => item !== slug));
      }
      return true;
    } catch (error) {
      notify("error", "更新技能状态失败", error instanceof Error ? error.message : "无法更新技能状态");
      return false;
    }
  };

  const uninstallSkill = async (slug: string, name: string): Promise<boolean> => {
    try {
      if (state.skillSlugs.includes(slug)) {
        await persistSkillSelection(state.skillSlugs.filter((item) => item !== slug));
      }
      const skills = await window.agentDesktop.uninstallSkill(slug);
      dispatch({ type: "skills.loaded", skills });
      notify("success", "技能已卸载", `已移除技能“${name}”`);
      return true;
    } catch (error) {
      notify("error", "卸载技能失败", error instanceof Error ? error.message : "无法卸载该技能");
      return false;
    }
  };

  const runImport = async (loader: () => Promise<SkillImportResult>): Promise<SkillView | null> => {
    try {
      const result = await loader();
      dispatch({ type: "skills.loaded", skills: result.skills });
      if (result.imported) notify("success", "技能已导入", `已导入本地技能“${result.imported.name}”`);
      return result.imported;
    } catch (error) {
      notify("error", "导入技能失败", error instanceof Error ? error.message : "无法导入本地技能");
      return null;
    }
  };

  const importCustomSkill = (): Promise<SkillView | null> => runImport(() => window.agentDesktop.importCustomSkill());
  const importZipSkill = (): Promise<SkillView | null> => runImport(() => window.agentDesktop.importCustomZip());
  const importSkillPath = (path: string): Promise<SkillView | null> => runImport(() => window.agentDesktop.importSkillPath(path));

  const listMarketSkills = useCallback(
    (query: { keyword?: string; category?: string; page?: number; pageSize?: number }) =>
      window.agentDesktop.listMarketSkills(query),
    [],
  );
  const listSkillCategories = useCallback(() => window.agentDesktop.listSkillCategories(), []);
  const getMarketSkill = useCallback((slug: string) => window.agentDesktop.getMarketSkill(slug), []);
  const getSkillContent = useCallback((slug: string) => window.agentDesktop.getSkillContent(slug), []);
  const getMarketSkillContent = useCallback((slug: string) => window.agentDesktop.getMarketSkillContent(slug), []);

  return {
    getActiveModel,
    refreshConversations,
    refreshConversationsSafely,
    login: (email: string, password: string) => authenticate("login", email, password),
    register: (email: string, password: string) => authenticate("register", email, password),
    logout,
    chooseWorkspace,
    newConversation,
    openConversation,
    renameConversation,
    deleteConversation,
    send,
    cancelRun,
    approveChange,
    rejectChange,
    activateModel,
    deleteModel,
    refreshSkills,
    toggleConversationSkill,
    refreshConnectors,
    getMcpConfig,
    saveMcpConfig,
    testMcpService,
    enableMcpService: (name: string) => setMcpServiceEnabled(name, true),
    disableMcpService: (name: string) => setMcpServiceEnabled(name, false),
    importMcpConfig,
    exportMcpConfig,
    persistConnectorSelection,
    toggleConversationConnector,
    addConnector,
    updateConnector,
    enableConnector,
    disableConnector,
    removeConnector,
    importConnectorPackage,
    confirmConnectorImport,
    loadConnectorLogs,
    installSkill,
    toggleSkill,
    uninstallSkill,
    importCustomSkill,
    importZipSkill,
    importSkillPath,
    listMarketSkills,
    listSkillCategories,
    getMarketSkill,
    getSkillContent,
    getMarketSkillContent,
  };
}
