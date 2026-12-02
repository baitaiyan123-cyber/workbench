import type { CollaborationProgress, CollaborationReport, CollaborationState, ConnectorView, ExecutionMode, MessagePart, ModelView, RendererEvent, SkillView, WorkspaceView } from "./types";

export type ChatMessage = {
  role: "user" | "assistant" | "system";
  parts: MessagePart[];
  runId?: string;
  progress?: ProgressItem[];
  reasoning?: Record<string, string>;
  durationMs?: number;
  collaboration?: CollaborationState | null;
};

export type Approval = {
  requestId: string;
  path: string;
  operation: string;
  patch: string;
  command?: string;
  cwd?: string;
  timeoutMs?: number;
  sandbox?: string;
};

export type Notice = {
  id: string;
  kind: "error" | "warning" | "success";
  title: string;
  message: string;
};

export type ProgressItem = {
  stage: string;
  status: string;
  title: string;
  summary: string;
  tool?: string;
  requestId?: string;
  stepId?: string;
  resultId?: string;
  resultChars?: number;
  command?: string;
  cwd?: string;
  exitCode?: number;
  output?: string;
  sandbox?: string;
  source?: string;
  connectorId?: string;
  connectorName?: string;
  transport?: string;
  durationMs?: number;
  errorCode?: string;
  retryable?: boolean;
};

export type ContextUsage = {
  inputTokens: number;
  outputTokens: number;
  contextWindowTokens: number;
  contextUsageRatio: number;
  contextUsagePercent: number;
  compressionCount: number;
  compressionApplied: boolean;
};

export type ConversationView = {
  id: string;
  title: string | null;
  updatedAt: string;
  workspaceId: string | null;
  workspaceName: string | null;
  contextUsage?: ContextUsage | null;
};

export type AppState = {
  authenticated: boolean;
  accountEmail: string | null;
  workspace: WorkspaceView | null;
  workspaceLocked: boolean;
  workspaceUnavailable: boolean;
  conversationWorkspaceId: string | null;
  conversationId: string | null;
  runId: string | null;
  runStartedAt: number | null;
  connection: "未登录" | "未连接" | "连接中" | "已连接" | "已断开";
  statusText: string;
  messages: ChatMessage[];
  events: string[];
  progress: ProgressItem[];
  reasoning: Record<string, string>;
  contextUsage: ContextUsage | null;
  usageByConversation: Record<string, ContextUsage>;
  processing: boolean;
  pendingApproval: Approval | null;
  notices: Notice[];
  conversations: ConversationView[];
  models: ModelView[];
  activeModelId: string | null;
  skills: SkillView[];
  skillSlugs: string[];
  connectors: ConnectorView[];
  connectorIds: string[];
  connectorNames: string[];
  executionMode: ExecutionMode;
  collaboration: CollaborationState | null;
};

export const initialState: AppState = {
  authenticated: false,
  accountEmail: null,
  workspace: null,
  workspaceLocked: false,
  workspaceUnavailable: false,
  conversationWorkspaceId: null,
  conversationId: null,
  runId: null,
  runStartedAt: null,
  connection: "未连接",
  statusText: "请登录后开始聊天",
  messages: [],
  events: [],
  progress: [],
  reasoning: {},
  contextUsage: null,
  usageByConversation: {},
  processing: false,
  pendingApproval: null,
  notices: [],
  conversations: [],
  models: [],
  activeModelId: null,
  skills: [],
  skillSlugs: [],
  connectors: [],
  connectorIds: [],
  connectorNames: [],
  executionMode: "auto",
  collaboration: null,
};

export function validateAuthInput(email: string, password: string): string | null {
  if (!email.trim()) return "请输入邮箱";
  if (!email.includes("@")) return "请输入有效邮箱";
  if (!password.trim()) return "请输入密码";
  if (password.length < 8) return "密码至少需要 8 位";
  return null;
}

export function getChatLockMessage(authenticated: boolean): string | null {
  return authenticated ? null : "请先登录后才能继续聊天";
}

function reduceCollaborationEvent(state: AppState, eventName: string, data: Record<string, unknown>): AppState {
  const current: CollaborationState = state.collaboration ?? {
    parentRunId: state.runId ?? String(data.parent_run_id ?? ""),
    status: "running",
    tasks: [],
    reports: [],
  };
  if (eventName === "orchestration.plan_created") {
    const tasks = Array.isArray(data.tasks)
      ? data.tasks
        .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === "object"))
        .map((item) => ({
          id: String(item.id ?? ""),
          title: String(item.title ?? ""),
          role: String(item.role ?? ""),
          status: "pending",
          ...(typeof item.instruction === "string" ? { instruction: item.instruction } : {}),
          ...(typeof item.priority === "number" ? { priority: item.priority } : {}),
          ...(Array.isArray(item.depends_on) ? { depends_on: item.depends_on.map(String) } : {}),
        }))
      : [];
    return { ...state, collaboration: { ...current, status: "waiting_for_approval", reason: String(data.reason ?? ""), tasks } };
  }
  const taskId = typeof data.task_id === "string" ? data.task_id : null;
  const childRunId = typeof data.child_run_id === "string" ? data.child_run_id : null;
  const isProgressEvent = eventName === "child_run.progress" || eventName === "child_run.waiting_for_approval";
  const progress: CollaborationProgress | null = isProgressEvent
    ? {
        stage: String(data.stage ?? ""),
        status: String(data.status ?? (eventName === "child_run.waiting_for_approval" ? "waiting" : "running")),
        title: String(data.title ?? "处理中"),
        summary: String(data.summary ?? ""),
        ...(typeof data.tool === "string" ? { tool: data.tool } : {}),
        ...(typeof data.duration_ms === "number" ? { durationMs: Math.max(0, data.duration_ms) } : {}),
      }
    : null;
  const tasks = taskId
    ? current.tasks.map((task) => task.id === taskId
      ? (() => {
          const updated = {
            ...task,
            ...(childRunId ? { child_run_id: childRunId } : {}),
            status: eventName.endsWith("failed") ? "failed" : eventName.endsWith("cancelled") ? "cancelled" : eventName.includes("completed") || eventName.includes("report") ? "succeeded" : eventName === "child_run.waiting_for_approval" ? "waiting_for_approval" : "running",
            ...(typeof data.error === "string" ? { error_message: data.error } : {}),
            ...(typeof data.summary === "string" && !progress ? { summary: data.summary } : {}),
          };
          if (!progress) return updated;
          const recentProgress = [...(task.recentProgress ?? []), progress].slice(-3);
          const toolCount = typeof data.tool_count === "number" && Number.isFinite(data.tool_count)
            ? Math.max(0, Math.floor(data.tool_count))
            : task.toolCount;
          return {
            ...updated,
            latestProgress: progress,
            recentProgress,
            ...(toolCount !== undefined ? { toolCount } : {}),
          };
        })()
      : task)
    : current.tasks;
  const status = eventName === "orchestration.plan_confirmed" ? "running"
    : eventName === "orchestration.plan_rejected" ? "rejected"
      : eventName === "orchestration.completed" ? "succeeded"
        : eventName === "orchestration.cancelled" ? "cancelled"
          : eventName === "orchestration.partial_failure" ? "partial_failure"
            : current.status;
  const reports = eventName === "child_run.report_created" && childRunId
    ? [...current.reports, {
        child_run_id: childRunId,
        summary: String(data.summary ?? ""),
        findings: [],
        recommendations: [],
        artifacts: [],
        confidence: Number(data.confidence ?? 0),
        needs_follow_up: false,
      } as CollaborationReport]
    : current.reports;
  return { ...state, collaboration: { ...current, status, tasks, reports } };
}

export function reduce(state: AppState, event: RendererEvent): AppState {
  switch (event.type) {
    case "auth.logged_in":
      return {
        ...state,
        authenticated: true,
        accountEmail: typeof event.email === "string" ? event.email : state.accountEmail,
        connection: state.workspace ? "连接中" : "未连接",
        statusText: state.workspace ? "正在连接工作区" : "可直接开始聊天",
      };
    case "auth.logged_out":
      return { ...state, authenticated: false, accountEmail: null, processing: false, runStartedAt: null, skillSlugs: [], connectorIds: [], connectorNames: [], contextUsage: null, usageByConversation: {}, collaboration: null, statusText: "请登录后继续聊天" };
    case "run.started":
      return {
        ...state,
        processing: true,
        runId: typeof event.runId === "string" ? event.runId : state.runId,
        runStartedAt: typeof state.runStartedAt === "number" ? state.runStartedAt : Date.now(),
        statusText: "处理中",
        collaboration: null,
        progress: [],
        reasoning: {},
      };
    case "run.failed":
      return {
        ...state,
        processing: false,
        runStartedAt: null,
        statusText: "运行失败",
        events: [...state.events, String(event.error ?? "运行失败")],
      };
    case "execution.mode":
      return { ...state, executionMode: event.mode === "single" ? "single" : "auto" };
    case "connection.status":
      const unauthenticated = event.reason === "AUTH_REQUIRED" || event.reason === "AUTH_EXPIRED";
      const connection = unauthenticated
        ? "未登录"
        : event.status === "connected"
          ? "已连接"
          : event.status === "connecting"
            ? "连接中"
            : event.reason === "SERVICE_UNAVAILABLE"
              ? "未连接"
              : "已断开";
      const notices = event.reason === "AUTH_EXPIRED" && state.authenticated
        ? [
            ...state.notices.filter((notice) => notice.id !== "auth-expired"),
            { id: "auth-expired", kind: "error" as const, title: "登录已失效", message: "登录已失效，请重新登录" },
          ]
        : state.notices;
      return {
        ...state,
        authenticated: unauthenticated ? false : state.authenticated,
        accountEmail: unauthenticated ? null : state.accountEmail,
        connection,
        statusText: event.status === "connected" ? "服务已连接" : event.reason === "SERVICE_UNAVAILABLE" ? "服务未启动" : unauthenticated ? "请登录" : event.reason === "NO_WORKSPACE" ? "可直接开始聊天" : "连接失败",
        notices,
      };
    case "workspace.changed":
      if (state.workspaceLocked) return state;
      return { ...state, workspace: event.workspace as WorkspaceView, workspaceUnavailable: false, statusText: "工作区已选择" };
    case "conversation.list":
      return { ...state, conversations: event.conversations as ConversationView[] };
    case "conversation.new":
      return {
        ...state,
        conversationId: null,
        conversationWorkspaceId: null,
        workspace: null,
        workspaceLocked: false,
        workspaceUnavailable: false,
        runId: null,
        runStartedAt: null,
        messages: [],
        events: [],
        progress: [],
        reasoning: {},
        collaboration: null,
        contextUsage: null,
        processing: false,
        pendingApproval: null,
        skillSlugs: [],
        connectorIds: [],
        connectorNames: [],
        statusText: "等待发送第一条消息",
      };
    case "conversation.locked":
      return {
        ...state,
        conversationId: typeof event.conversationId === "string" ? event.conversationId : state.conversationId,
        ...(event.workspaceId !== undefined
          ? { conversationWorkspaceId: typeof event.workspaceId === "string" ? event.workspaceId : null }
          : {}),
        workspaceLocked: true,
      };
    case "conversation.unlocked":
      return { ...state, workspaceLocked: false };
    case "conversation.opened": {
      const conversationId = String(event.conversationId);
      const messages = Array.isArray(event.messages) ? event.messages as ChatMessage[] : [];
      const activeRunId = typeof event.runId === "string" ? event.runId : null;
      const progress = Array.isArray(event.progress) ? event.progress as ProgressItem[] : [];
      const reasoning = (event.reasoning ?? {}) as Record<string, string>;
      return {
        ...state,
        conversationId,
        conversationWorkspaceId: typeof event.workspaceId === "string" ? event.workspaceId : null,
        workspace: (event.workspace ?? null) as WorkspaceView | null,
        workspaceUnavailable: Boolean(event.workspaceUnavailable),
        workspaceLocked: true,
        runId: activeRunId,
        runStartedAt: activeRunId ? Date.now() : null,
        messages,
        events: [],
        progress,
        reasoning,
        collaboration: (event.collaboration ?? null) as CollaborationState | null,
        contextUsage: state.usageByConversation[conversationId]
          ?? (event.contextUsage as ContextUsage | null | undefined)
          ?? null,
        processing: Boolean(activeRunId),
        pendingApproval: null,
        skillSlugs: Array.isArray(event.skillSlugs)
          ? (event.skillSlugs as unknown[]).filter((slug): slug is string => typeof slug === "string")
          : [],
        connectorIds: Array.isArray(event.connectorIds)
          ? (event.connectorIds as unknown[]).filter((id): id is string => typeof id === "string")
          : state.connectorIds,
        connectorNames: Array.isArray(event.connectorNames)
          ? (event.connectorNames as unknown[]).filter((name): name is string => typeof name === "string")
          : [],
        statusText: activeRunId ? "处理中" : "已加载历史会话",
      };
    }
    case "message.appended": {
      const message = event.message as ChatMessage | undefined;
      if (!message || !["user", "assistant", "system"].includes(message.role)) return state;
      return { ...state, messages: [...state.messages, message] };
    }
    case "approval.resolved":
      return { ...state, pendingApproval: null, statusText: String(event.statusText ?? "本地修改已处理") };
    case "models.loaded": {
      const activeModelId = typeof event.activeModelId === "string" ? event.activeModelId : null;
      return {
        ...state,
        activeModelId,
        models: Array.isArray(event.models) ? event.models as ModelView[] : [],
      };
    }
    case "skills.loaded": {
      const skills = Array.isArray(event.skills) ? event.skills as SkillView[] : [];
      const active = new Set(skills.filter((skill) => skill.enabled).map((skill) => skill.slug));
      return { ...state, skills, skillSlugs: state.skillSlugs.filter((slug) => active.has(slug)) };
    }
    case "skills.selection":
      return {
        ...state,
        skillSlugs: Array.isArray(event.slugs)
          ? Array.from(new Set((event.slugs as unknown[]).filter((slug): slug is string => typeof slug === "string")))
          : [],
      };
    case "connectors.loaded": {
      const connectors = Array.isArray(event.connectors) ? event.connectors as ConnectorView[] : [];
      const known = new Set(connectors.flatMap((connector) => connector.id && connector.status === "running" ? [connector.id] : []));
      const connectorIds = state.connectorIds.filter((id) => known.has(id));
      return {
        ...state,
        connectors,
        connectorIds,
        connectorNames: state.connectorNames.filter((name) => connectors.some((connector) => connector.name === name)),
      };
    }
    case "connectors.selection":
      return {
        ...state,
        connectorIds: Array.isArray(event.ids)
          ? Array.from(new Set((event.ids as unknown[]).filter((id): id is string => typeof id === "string")))
          : state.connectorIds,
        connectorNames: Array.isArray(event.names)
          ? Array.from(new Set((event.names as unknown[]).filter((name): name is string => typeof name === "string")))
          : [],
      };
    case "connector.status": {
      const connectorId = String(event.connectorId ?? "");
      if (!connectorId) return state;
      const status = event.status as ConnectorView["status"];
      return {
        ...state,
        connectors: state.connectors.map((connector) => connector.id === connectorId
          ? { ...connector, status, toolCount: typeof event.toolCount === "number" ? event.toolCount : connector.toolCount, lastError: typeof event.lastError === "string" ? event.lastError : connector.lastError }
          : connector),
        connectorIds: status === "running" ? state.connectorIds : state.connectorIds.filter((id) => id !== connectorId),
      };
    }
    case "conversation.renamed": {
      const conversationId = String(event.conversationId);
      const title = String(event.title);
      return {
        ...state,
        conversations: state.conversations.map((conversation) => conversation.id === conversationId ? { ...conversation, title } : conversation),
      };
    }
    case "conversation.deleted": {
      const conversationId = String(event.conversationId);
      const isCurrent = state.conversationId === conversationId;
      const usageByConversation = { ...state.usageByConversation };
      delete usageByConversation[conversationId];
      return {
        ...state,
        usageByConversation,
        conversations: state.conversations.filter((conversation) => conversation.id !== conversationId),
        ...(isCurrent ? {
          conversationId: null,
          conversationWorkspaceId: null,
          workspace: null,
          workspaceLocked: false,
          workspaceUnavailable: false,
          runId: null,
          runStartedAt: null,
          messages: [],
          events: [],
          progress: [],
          reasoning: {},
          contextUsage: null,
          processing: false,
          pendingApproval: null,
          skillSlugs: [],
          connectorIds: [],
          connectorNames: [],
          statusText: "会话已删除",
        } : {}),
      };
    }
    case "tool.approval_required": {
      const operation = String(event.operation);
      const isExec = operation === "workspace.exec";
      return {
        ...state,
        pendingApproval: {
          requestId: String(event.request_id),
          path: String(event.path),
          operation,
          patch: String(event.patch ?? ""),
          ...(typeof event.command === "string" ? { command: event.command } : {}),
          ...(typeof event.cwd === "string" ? { cwd: event.cwd } : {}),
          ...(typeof event.timeout_ms === "number" ? { timeoutMs: event.timeout_ms } : {}),
          ...(typeof event.sandbox === "string" ? { sandbox: event.sandbox } : {}),
        },
        statusText: isExec ? "等待确认命令执行" : "等待确认本地修改",
        events: [
          ...state.events,
          isExec
            ? `等待确认命令：${String(event.command ?? "")}`
            : `等待确认：${operation} ${String(event.path)}`,
        ],
      };
    }
    case "agent.progress":
      return {
        ...state,
        progress: [
          ...state.progress,
          {
            stage: String(event.stage ?? ""),
            status: String(event.status ?? ""),
            title: String(event.title ?? ""),
            summary: String(event.summary ?? ""),
            ...(event.tool ? { tool: String(event.tool) } : {}),
            ...(event.request_id ? { requestId: String(event.request_id) } : {}),
            ...(event.step_id ? { stepId: String(event.step_id) } : {}),
            ...(event.result_id ? { resultId: String(event.result_id) } : {}),
            ...(typeof event.result_chars === "number" ? { resultChars: event.result_chars } : {}),
            ...(typeof event.command === "string" ? { command: event.command } : {}),
            ...(typeof event.cwd === "string" ? { cwd: event.cwd } : {}),
            ...(typeof event.exit_code === "number" ? { exitCode: event.exit_code } : {}),
            ...(typeof event.output === "string" ? { output: event.output } : {}),
            ...(typeof event.sandbox === "string" ? { sandbox: event.sandbox } : {}),
            ...(event.source ? { source: String(event.source) } : {}),
            ...(event.connector_id ? { connectorId: String(event.connector_id) } : {}),
            ...(event.connector_name ? { connectorName: String(event.connector_name) } : {}),
            ...(event.transport ? { transport: String(event.transport) } : {}),
            ...(typeof event.duration_ms === "number" ? { durationMs: event.duration_ms } : {}),
            ...(event.error_code ? { errorCode: String(event.error_code) } : {}),
            ...(typeof event.retryable === "boolean" ? { retryable: event.retryable } : {}),
          },
        ].slice(-20),
      };
    case "run.usage": {
      const numberValue = (value: unknown): number => {
        const parsed = Number(value);
        return Number.isFinite(parsed) ? Math.max(0, parsed) : 0;
      };
      const ratio = Math.min(1, numberValue(event.context_usage_ratio));
      const usage = {
        inputTokens: numberValue(event.input_tokens),
        outputTokens: numberValue(event.output_tokens),
        contextWindowTokens: numberValue(event.context_window_tokens),
        contextUsageRatio: ratio,
        contextUsagePercent: Math.round(ratio * 1000) / 10,
        compressionCount: Math.round(numberValue(event.compression_count)),
        compressionApplied: Boolean(event.compression_applied),
      };
      return {
        ...state,
        contextUsage: usage,
        ...(state.conversationId
          ? { usageByConversation: { ...state.usageByConversation, [state.conversationId]: usage } }
          : {}),
      };
    }
    case "run.event": {
      if (typeof event.runId === "string" && event.runId !== state.runId) return state;
      const eventName = String(event.eventName);
      const data = (event.data ?? {}) as Record<string, unknown>;
      if (eventName.startsWith("orchestration.") || eventName.startsWith("child_run.")) {
        return reduceCollaborationEvent(state, eventName, data);
      }
      if (eventName === "agent.progress") {
        return reduce(state, { type: "agent.progress", ...data });
      }
      if (eventName === "tool.started" || eventName === "tool.succeeded") return state;
      if (eventName === "tool.failed" && typeof data.source === "string" && data.source !== "workspace") {
        return state;
      }
      if (eventName === "assistant.reasoning.delta") {
        const content = String(data.content ?? "");
        const stepId = String(data.step_id ?? "");
        if (!content || !stepId) return state;
        return {
          ...state,
          reasoning: { ...state.reasoning, [stepId]: `${state.reasoning[stepId] ?? ""}${content}` },
        };
      }
      if (eventName === "run.usage") {
        return reduce(state, { type: "run.usage", ...data });
      }
      if (eventName === "assistant.part.started" || eventName === "assistant.part.delta" || eventName === "assistant.part.completed") {
        const index = typeof data.index === "number" ? data.index : -1;
        if (index < 0) return state;
        const lastMessage = state.messages[state.messages.length - 1];
        const streaming = lastMessage?.role === "assistant"
          ? lastMessage
          : { role: "assistant" as const, runId: state.runId ?? undefined, parts: [] as MessagePart[] };
        const parts = [...streaming.parts];
        if (eventName === "assistant.part.started") {
          const type = String(data.type ?? "");
          if (!type) return state;
          if (type !== "markdown" && type !== "code") return state;
          parts[index] = { type, content: "" } as MessagePart;
        } else if (eventName === "assistant.part.delta") {
          const content = String(data.content ?? "");
          const part = parts[index];
          if (!content || !part || (part.type !== "markdown" && part.type !== "code")) return state;
          parts[index] = { ...part, content: `${part.content}${content}` } as MessagePart;
        } else {
          const part = data.part as MessagePart | undefined;
          if (!part || typeof part !== "object" || typeof part.type !== "string") return state;
          parts[index] = part;
        }
        const messages = lastMessage?.role === "assistant"
          ? [...state.messages.slice(0, -1), { ...lastMessage, parts }]
          : [...state.messages, { ...streaming, parts }];
        return { ...state, processing: true, statusText: "Agent 正在生成回复", messages };
      }
      if (eventName === "assistant.delta") {
        const content = String(data.content ?? "");
        if (!content) return state;
        const lastMessage = state.messages[state.messages.length - 1];
        const messages = lastMessage?.role === "assistant"
          ? (() => {
              const lastPart = lastMessage.parts[lastMessage.parts.length - 1];
              const parts = lastPart?.type === "markdown"
                ? [...lastMessage.parts.slice(0, -1), { type: "markdown" as const, content: `${lastPart.content}${content}` }]
                : [...lastMessage.parts, { type: "markdown" as const, content }];
              return [...state.messages.slice(0, -1), { ...lastMessage, runId: state.runId ?? lastMessage.runId, parts }];
            })()
          : [...state.messages, { role: "assistant" as const, runId: state.runId ?? undefined, parts: [{ type: "markdown" as const, content }] }];
        return { ...state, processing: true, statusText: "Agent 正在生成回复", messages };
      }
      if (eventName === "run.completed") {
        const parts: MessagePart[] = Array.isArray(data.parts)
          ? data.parts as MessagePart[]
          : [{ type: "markdown", content: String(data.content ?? "") }];
        const durationMs = typeof state.runStartedAt === "number"
          ? Math.max(0, Date.now() - state.runStartedAt)
          : undefined;
        const lastMessage = state.messages[state.messages.length - 1];
        const reply: ChatMessage = {
          role: "assistant",
          parts,
          ...(state.runId ? { runId: state.runId } : {}),
          ...(state.progress.length
            ? { progress: state.progress, reasoning: state.reasoning, ...(durationMs !== undefined ? { durationMs } : {}) }
            : {}),
          ...(state.collaboration?.tasks.length ? { collaboration: state.collaboration } : {}),
        };
        const messages = state.processing && lastMessage?.role === "assistant"
          ? [...state.messages.slice(0, -1), reply]
          : [...state.messages, reply];
        return {
          ...state,
          statusText: "运行完成",
          processing: false,
          runStartedAt: null,
          messages,
          progress: [],
          reasoning: {},
          collaboration: null,
          events: [...state.events, "Agent 已完成"],
        };
      }
      if (eventName === "tool.failed") {
        return {
          ...state,
          statusText: data.status === "rejected" ? "已拒绝执行，Agent 正在继续处理" : "工具执行失败",
          events: [...state.events, eventName],
        };
      }
      if (eventName === "run.failed" || eventName === "run.cancelled") {
        const lastMessage = state.messages[state.messages.length - 1];
        const keepTrace = state.progress.length > 0;
        const collaboration = state.collaboration?.tasks.length ? state.collaboration : null;
        const hasTrace = keepTrace || Boolean(collaboration);
        const attachToReply = hasTrace && lastMessage?.role === "assistant" && !lastMessage.progress && !lastMessage.collaboration;
        const durationMs = typeof state.runStartedAt === "number"
          ? Math.max(0, Date.now() - state.runStartedAt)
          : undefined;
        const trace = {
          ...(keepTrace
            ? { progress: state.progress, reasoning: state.reasoning, ...(durationMs !== undefined ? { durationMs } : {}) }
            : {}),
          ...(collaboration ? { collaboration } : {}),
        };
        const messages = !hasTrace
          ? state.messages
          : attachToReply
            ? [...state.messages.slice(0, -1), { ...lastMessage, ...trace }]
            : [...state.messages, {
                role: "assistant" as const,
                parts: [],
                ...(state.runId ? { runId: state.runId } : {}),
                ...trace,
              }];
        return {
          ...state,
          processing: false,
          runStartedAt: null,
          statusText: eventName === "run.cancelled" ? "运行已取消" : "运行失败",
          messages,
          progress: [],
          reasoning: {},
          collaboration: null,
          events: [...state.events, eventName === "run.failed" ? String(data.error ?? "运行失败") : eventName],
        };
      }
      return { ...state, statusText: "正在处理工作区工具", events: [...state.events, eventName] };
    }
    case "ui.notice.add": {
      const notice = event.notice as Notice;
      return { ...state, notices: [...state.notices, notice].slice(-4) };
    }
    case "ui.notice.remove":
      return { ...state, notices: state.notices.filter((notice) => notice.id !== String(event.noticeId)) };
    default:
      return state;
  }
}
