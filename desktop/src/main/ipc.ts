import { createHash, randomUUID } from "node:crypto";
import { app, BrowserWindow, dialog, ipcMain, safeStorage } from "electron";
import { watchFile, unwatchFile } from "node:fs";
import { readFile, realpath, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { applyTextPatch, listDirectory, readArtifactFile, readTextFile, WorkspaceError } from "./workspace-operations";
import { shouldRequireApproval } from "./approval-policy";
import { buildApprovalEvent } from "./approval-event";
import { detectSandboxBackend } from "./command-sandbox";
import { CommandRegistry, executeWorkspaceCommand } from "./command-execution";
import { resolveApprovalWorkspace } from "./approval-workspace";
import { showHtmlPreviewWindow } from "./preview-window";
import { getConnectionPrerequisite } from "./connection-state";
import { ConnectorSelectionStore, ConnectorStore } from "./connector-store";
import { analyzeConnectorPackage, installConnectorPackage, normalizePackageCandidate, type PackageAnalysis, type PackageCandidate, type PackageEnvField } from "./connector-package";
import { ensureConnectorDependencies, inferConnectorInstallPlan, resolveConnectorPythonCommand } from "./connector-dependencies";
import { createSecretStore } from "./connector-secrets";
import { createConnectorRuntimeClient } from "./connector-runtime-client";
import type { ConnectorHeaderInput, ConnectorRecord, ConnectorRuntimeTarget, ConnectorEnvValue } from "./connector-types";
import { getMcpPackageMetadata, mcpServerId, normalizeMcpServer, parseMcpConfig, type McpConfigDocument, type McpDiagnostic, type McpServerConfig } from "./mcp-config";
import { migrateConnectorRecords, McpConfigStore, McpStateStore, resolveMcpServerSecrets } from "./mcp-config-store";
import { PermissionStore, type PermissionMode } from "./permission-store";
import { isUuid } from "./conversation-id";
import { formatHttpError } from "./http-error";
import { readJsonResponse } from "./http-response";
import { ModelStore, type ModelSaveInput } from "./model-store";
import { DEFAULT_BASE_URL, normalizeToolName, ServerClient, type ToolRequest, type ToolResult } from "./server-client";
import { readSkillMarkdownFromZip, SkillSelectionStore, SkillStore } from "./skill-store";
import { SkillHubClient } from "./skillhub-client";
import { WorkspaceStore, type WorkspaceRecord } from "./workspace-store";

type SendMessageInput = {
  conversationId: string;
  content: string;
  executionMode?: "single" | "auto";
  skillSlugs?: string[] | null;
  connectorIds?: string[] | null;
  connectorNames?: string[] | null;
};

type PendingConnectorImport = {
  bytes: Uint8Array;
  analysis: PackageAnalysis;
  createdAt: number;
};

let shutdownConnectorRuntime: (() => Promise<void>) | null = null;

export async function shutdownIpcResources(): Promise<void> {
  await shutdownConnectorRuntime?.();
}

type AuthInput = { email: string; password: string };

type PendingApproval = {
  request: ToolRequest;
  window: BrowserWindow;
};

async function supportsSelectableStdio(packageInfo: NonNullable<ConnectorRecord["package"]>): Promise<boolean> {
  if (packageInfo.runtime !== "python") return false;
  const entry = packageInfo.args.find((arg) => /\.(?:py|pyw)$/i.test(arg) && !arg.startsWith("-"));
  if (!entry) return false;
  try {
    const source = await readFile(join(packageInfo.packagePath, packageInfo.cwd || ".", entry), "utf8");
    return /mcp\.run\s*\(\s*transport\s*=\s*["']stdio["']/s.test(source)
      && /mcp\.run\s*\(\s*transport\s*=\s*["']http["']/s.test(source)
      && /(?:os\.getenv|process\.env)\s*\(?.*MCP_TRANSPORT/s.test(source);
  } catch {
    return false;
  }
}

function errorResult(request: ToolRequest, error: unknown): ToolResult {
  const known = error instanceof WorkspaceError;
  return {
    type: "tool.result",
    request_id: request.request_id,
    success: false,
    status: known && (error as WorkspaceError).code === "FILE_CONFLICT" ? "conflict" : "failed",
    error_code: known ? (error as WorkspaceError).code : "FILE_OPERATION_FAILED",
    error_message: error instanceof Error ? error.message : "工作区操作失败",
  };
}

export function registerIpcHandlers(window: BrowserWindow): () => void {
  const store = new WorkspaceStore(join(app.getPath("userData"), "workspace.json"));
  const modelStore = new ModelStore(join(app.getPath("userData"), "models.json"), {
    encrypt: (value) => {
      if (!safeStorage.isEncryptionAvailable()) throw new Error("系统密钥链不可用，无法安全保存 API Key");
      return safeStorage.encryptString(value).toString("base64");
    },
    decrypt: (value) => {
      if (!safeStorage.isEncryptionAvailable()) throw new Error("系统密钥链不可用，无法读取 API Key");
      return safeStorage.decryptString(Buffer.from(value, "base64"));
    },
  });
  const permissionStore = new PermissionStore(join(app.getPath("userData"), "permissions.json"));
  const skillStore = new SkillStore(join(app.getPath("userData"), "skills"));
  const skillSelections = new SkillSelectionStore(join(app.getPath("userData"), "skill-selections.json"));
  const connectorSecrets = createSecretStore(join(app.getPath("userData"), "connector-secrets.json"), {
    isEncryptionAvailable: () => safeStorage.isEncryptionAvailable(),
    encryptString: (value) => safeStorage.encryptString(value),
    decryptString: (value) => safeStorage.decryptString(value),
  });
  const connectorStore = new ConnectorStore(join(app.getPath("userData"), "connectors.json"), connectorSecrets);
  const connectorSelections = new ConnectorSelectionStore(join(app.getPath("userData"), "connector-selections.json"));
  const mcpConfigPath = join(app.getPath("userData"), "mcp.json");
  const mcpConfigStore = new McpConfigStore(mcpConfigPath);
  const mcpStateStore = new McpStateStore(join(app.getPath("userData"), "mcp-state.json"));
  const skillHub = new SkillHubClient();
  const client = new ServerClient();
  const pendingApprovals = new Map<string, PendingApproval>();
  const streamControllers = new Map<string, AbortController>();
  const commandRegistry = new CommandRegistry();
  const pendingConnectorImports = new Map<string, PendingConnectorImport>();
  const sandboxBackend = detectSandboxBackend();
  let autoConnectTimer: ReturnType<typeof setTimeout> | null = null;
  let activeWorkspaceId: string | null = null;
  let permissionMode: PermissionMode = "default";
  let rendererReady = false;
  void permissionStore.get().then((mode) => { permissionMode = mode; });
  let latestStatus: Record<string, unknown> = {
    type: "connection.status",
    status: "disconnected",
    reason: "AUTH_REQUIRED",
  };

  const emit = (event: Record<string, unknown>) => {
    if (event.type === "connection.status") latestStatus = event;
    if (rendererReady) window.webContents.send("agent:event", event);
  };

  type McpConfigSnapshot = {
    source: string;
    document: McpConfigDocument;
    diagnostics: McpDiagnostic[];
    mtimeMs: number | null;
  };

  let mcpConfigInitialization: Promise<void> | null = null;
  let mcpWatcherStarted = false;
  let mcpWatchTimer: ReturnType<typeof setTimeout> | null = null;
  let mcpLastMtimeMs: number | null = null;

  const mcpWatcher = () => {
    if (mcpWatchTimer !== null) clearTimeout(mcpWatchTimer);
    mcpWatchTimer = setTimeout(() => {
      mcpWatchTimer = null;
      void mcpConfigStore.read().then(({ mtimeMs }) => {
        if (mtimeMs === mcpLastMtimeMs) return;
        mcpLastMtimeMs = mtimeMs;
        emit({ type: "connector.config-changed", mtimeMs });
      }).catch(() => undefined);
    }, 100);
  };

  const startMcpWatcher = (mtimeMs: number | null): void => {
    mcpLastMtimeMs = mtimeMs;
    if (mcpWatcherStarted) return;
    mcpWatcherStarted = true;
    watchFile(mcpConfigPath, { interval: 250 }, mcpWatcher);
  };

  const initializeMcpConfig = async (): Promise<void> => {
    if (mcpConfigInitialization) return mcpConfigInitialization;
    mcpConfigInitialization = (async () => {
      const current = await mcpConfigStore.read();
      const records = await connectorStore.listRecords();
      if (current.mtimeMs === null) {
        const legacyRecords = records.filter((record) => record.source === "remote" || record.source === "package");
        await mcpConfigStore.save(migrateConnectorRecords(legacyRecords));
        const desiredEnabled = Object.create(null) as Record<string, boolean>;
        for (const record of legacyRecords) desiredEnabled[record.name] = record.desiredEnabled;
        await mcpStateStore.initialize(desiredEnabled);
      } else {
        const parsed = parseMcpConfig(current.source);
        const legacyPackages = records.filter((record) => record.source === "package" && record.package);
        const missingPackages = legacyPackages.filter((record) => !Object.prototype.hasOwnProperty.call(parsed.document.mcpServers, record.name));
        if (!parsed.diagnostics.some((diagnostic) => diagnostic.severity === "error") && missingPackages.length > 0) {
          const migrated = migrateConnectorRecords(missingPackages);
          await mcpConfigStore.save({
            ...parsed.document,
            mcpServers: { ...parsed.document.mcpServers, ...migrated.mcpServers },
          });
        }
      }
      const snapshot = await mcpConfigStore.read();
      startMcpWatcher(snapshot.mtimeMs);
    })();
    return mcpConfigInitialization;
  };

  const readMcpConfig = async (): Promise<McpConfigSnapshot> => {
    await initializeMcpConfig();
    const { source, mtimeMs } = await mcpConfigStore.read();
    const parsed = parseMcpConfig(source);
    return { source, document: parsed.document, diagnostics: parsed.diagnostics, mtimeMs };
  };

  const diagnosticsForService = (name: string, diagnostics: McpDiagnostic[]): McpDiagnostic[] => {
    const path = `mcpServers.${name}`;
    return diagnostics.filter((diagnostic) => diagnostic.severity === "error" && (diagnostic.path === path || diagnostic.path.startsWith(`${path}.`)));
  };

  const targetForMcpService = async (name: string, config: McpServerConfig, diagnostics: McpDiagnostic[]): Promise<ConnectorRuntimeTarget> => {
    const serviceErrors = diagnosticsForService(name, diagnostics);
    if (serviceErrors.length > 0) {
      throw new Error(serviceErrors.map((diagnostic) => `${diagnostic.path}: ${diagnostic.message}`).join("; "));
    }
    const resolved = await resolveMcpServerSecrets(config, connectorSecrets);
    const target = normalizeMcpServer(name, resolved);
    const packageMetadata = getMcpPackageMetadata(resolved);
    if (packageMetadata) {
      target.cwd = join(packageMetadata.packagePath, resolved.cwd ?? ".");
      target.command = await resolveConnectorPythonCommand(packageMetadata.packagePath, packageMetadata.runtime, target.command ?? "");
      target.env = { ...(resolved.env ?? {}) };
      target.portEnv = packageMetadata.portEnv;
    }
    return target;
  };

  const publicWorkspace = (workspace: WorkspaceRecord | null) => {
    if (!workspace) return null;
    return { workspaceId: workspace.workspaceId, displayName: workspace.displayName, rootFingerprint: workspace.rootFingerprint };
  };

  const getToken = async (): Promise<string> => {
    const credentials = await store.getCredentials();
    if (!credentials?.sessionToken) throw new Error("请先登录");
    return credentials.sessionToken;
  };

  const requestJson = async (path: string, init: RequestInit = {}): Promise<any> => {
    const token = await getToken();
    const response = await fetch(`${DEFAULT_BASE_URL}${path}`, {
      ...init,
      headers: { "Content-Type": "application/json", "X-Session-Token": token, ...(init.headers ?? {}) },
    });
    if (response.status === 401) {
      await store.clearCredentials();
      client.close();
      emit({ type: "connection.status", status: "disconnected", reason: "AUTH_EXPIRED" });
      throw new Error("登录已失效，请重新登录");
    }
    if (!response.ok) throw new Error(await formatHttpError(response, "服务请求"));
    return readJsonResponse(response);
  };
  const connectorRuntime = createConnectorRuntimeClient(requestJson);
  shutdownConnectorRuntime = async () => {
    try {
      await connectorRuntime.shutdown();
    } catch {
      // 未登录或服务已退出时，桌面端仍应继续退出。
    }
  };

  const resolveEnv = async (env: Record<string, ConnectorEnvValue>): Promise<Record<string, string>> => {
    const resolved: Record<string, string> = {};
    for (const [name, value] of Object.entries(env)) {
      const actual = typeof value === "string" ? value : await connectorSecrets.get(value.secretRef);
      if (actual !== null && actual !== undefined) resolved[name] = actual;
    }
    return resolved;
  };

  const targetForRecord = async (record: ConnectorRecord): Promise<ConnectorRuntimeTarget> => {
    if (record.source === "remote") {
      const token = record.remote?.tokenRef ? await connectorSecrets.get(record.remote.tokenRef) : null;
      const headers: Record<string, string> = {};
      for (const [name, value] of Object.entries(record.remote?.headers ?? {})) {
        const actual = typeof value === "string" ? value : await connectorSecrets.get(value.secretRef);
        if (actual !== null && actual !== undefined) headers[name] = actual;
      }
      return {
        id: record.id,
        name: record.name,
        source: record.source,
        transport: record.transport,
        url: record.remote?.url,
        ...(token ? { bearerToken: token } : {}),
        ...(Object.keys(headers).length ? { headers } : {}),
        ...(record.remote?.path ? { path: record.remote.path } : {}),
      };
    }
    const packageInfo = record.package;
    if (!packageInfo) throw new Error("本地连接器缺少运行配置");
    const command = await resolveConnectorPythonCommand(packageInfo.packagePath, packageInfo.runtime, packageInfo.command);
    const env = await resolveEnv(packageInfo.env);
    if (record.transport === "stdio" && await supportsSelectableStdio(packageInfo)) env.MCP_TRANSPORT = "stdio";
    return {
      id: record.id,
      name: record.name,
      source: record.source,
      transport: record.transport,
      command,
      args: packageInfo.args,
      cwd: join(packageInfo.packagePath, packageInfo.cwd || "."),
      env,
      ...(packageInfo.portEnv ? { portEnv: packageInfo.portEnv } : {}),
      ...(packageInfo.path ? { path: packageInfo.path } : {}),
    };
  };

  const publicConnector = (record: ConnectorRecord) => ({
    ...record,
    ...(record.remote ? { remote: { url: record.remote.url, ...(record.remote.path ? { path: record.remote.path } : {}) } } : {}),
    ...(record.package ? { package: { ...record.package, env: Object.fromEntries(Object.entries(record.package.env).map(([name, value]) => [name, typeof value === "string" && !/token|key|password|secret|cookie|authorization/i.test(name) ? value : ""])) } } : {}),
  });

  const runtimeViews = async (providedSnapshot?: McpConfigSnapshot) => {
    const snapshot = providedSnapshot ?? await readMcpConfig();
    const [records, statuses, state] = await Promise.all([
      connectorStore.listRecords(),
      connectorRuntime.list().catch(() => []),
      mcpStateStore.list(),
    ]);
    const statusById = new Map(statuses.map((status) => [status.connectorId, status]));
    const services = Object.entries(snapshot.document.mcpServers).map(([name, config]) => {
      const id = mcpServerId(name);
      const runtime = statusById.get(id);
      const serviceErrors = diagnosticsForService(name, snapshot.diagnostics);
      const packageMetadata = getMcpPackageMetadata(config);
      let target: ConnectorRuntimeTarget | null = null;
      try {
        target = normalizeMcpServer(name, config);
      } catch {
        // 保留无效服务供 renderer 展示诊断，但不允许其进入 runtime。
      }
      const status = runtime?.status ?? (serviceErrors.length > 0 ? "start-failed" : "closed");
      const packageInfo = packageMetadata ? {
        packagePath: packageMetadata.packagePath,
        runtime: packageMetadata.runtime,
        command: typeof config.command === "string" ? config.command : "",
        args: Array.isArray(config.args) ? config.args.filter((item): item is string => typeof item === "string") : [],
        cwd: typeof config.cwd === "string" ? config.cwd : ".",
        env: Object.fromEntries(Object.entries(config.env ?? {}).map(([key, value]) => [key, typeof value === "string" && !/token|key|password|secret|cookie|authorization/i.test(key) ? value : ""])),
        ...(packageMetadata.envSchema ? { envSchema: packageMetadata.envSchema } : {}),
        installState: packageMetadata.installState,
        ...(packageMetadata.install ? { install: packageMetadata.install } : {}),
        ...(packageMetadata.portEnv ? { portEnv: packageMetadata.portEnv } : {}),
        ...(typeof config.path === "string" ? { path: config.path } : {}),
      } : undefined;
      return {
        id,
        name,
        source: packageMetadata ? "package" as const : "remote" as const,
        transport: target?.transport ?? (config.command ? "stdio" : config.type ?? "streamable-http"),
        ...(target?.command ? { command: target.command, args: target.args ?? [] } : {}),
        desiredEnabled: state[name] ?? false,
        ...(target?.url ? { remote: { url: target.url, ...(target.path ? { path: target.path } : {}) } } : {}),
        ...(packageInfo ? { package: packageInfo } : {}),
        status,
        toolCount: runtime?.toolCount ?? 0,
        ...(runtime?.lastError ? { lastError: runtime.lastError } : serviceErrors.length ? { lastError: serviceErrors.map((item) => item.message).join("; ") } : {}),
        runtime: runtime ?? null,
      };
    });
    const configNames = new Set(Object.keys(snapshot.document.mcpServers));
    const packageViews = records.filter((record) => record.source === "package" && !configNames.has(record.name)).map((record) => {
      const runtime = statusById.get(record.id);
      const status = runtime?.status ?? (record.package?.installState === "installing" ? "installing" : "closed");
      return {
        ...publicConnector(record),
        status,
        toolCount: runtime?.toolCount ?? 0,
        ...(runtime?.lastError ? { lastError: runtime.lastError } : {}),
        runtime: runtime ?? null,
      };
    });
    return [...services, ...packageViews];
  };

  const autoConnect = async (workspaceId = activeWorkspaceId): Promise<void> => {
    const credentials = await store.getCredentials();
    const prerequisite = getConnectionPrerequisite(Boolean(credentials?.sessionToken), Boolean(workspaceId));
    if (prerequisite !== null) {
      emit({ type: "connection.status", status: "disconnected", reason: prerequisite });
      return;
    }
    if (!workspaceId || !credentials?.sessionToken) {
      client.close();
      return;
    }
    const workspace = await store.getWorkspace(workspaceId);
    if (!workspace) {
      client.close();
      emit({ type: "connection.status", status: "disconnected", reason: "NO_WORKSPACE" });
      return;
    }
    try {
      const response = await fetch(`${DEFAULT_BASE_URL}/api/workspaces`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Session-Token": credentials.sessionToken },
        body: JSON.stringify({ workspace_id: workspace.workspaceId, display_name: workspace.displayName, local_root_alias: workspace.displayName, root_fingerprint: workspace.rootFingerprint }),
      });
      if (response.status === 401) {
        await store.clearCredentials();
        emit({ type: "connection.status", status: "disconnected", reason: "AUTH_EXPIRED" });
        return;
      }
      if (!response.ok) throw new Error(`工作区登记失败：${response.status}`);
    } catch {
      emit({ type: "connection.status", status: "disconnected", reason: "SERVICE_UNAVAILABLE" });
      if (autoConnectTimer === null) {
        autoConnectTimer = setTimeout(() => {
          autoConnectTimer = null;
          void autoConnect();
        }, 5_000);
      }
    }
    client.connect(credentials.sessionToken, workspace.workspaceId);
  };

  const applyWorkspaceMutation = async (request: ToolRequest) => {
    const workspace = await resolveApprovalWorkspace(store, request.workspace_id);
    const tool = normalizeToolName(request.tool);
    return applyTextPatch(
      workspace.root,
      request.path,
      request.expected_hash ?? "",
      tool === "workspace.write" ? String(request.arguments?.content ?? "") : request.patch ?? "",
    );
  };

  client.onStatus((status, reason) => emit({ type: "connection.status", status, reason }));
  client.onToolRequest(async (request) => {
    const workspace = activeWorkspaceId ? await store.getWorkspace(activeWorkspaceId) : null;
    if (!workspace || request.workspace_id !== workspace.workspaceId) {
      client.sendToolResult(errorResult(request, new Error("工作区未匹配")));
      return;
    }
    const tool = normalizeToolName(request.tool);
    const normalizedRequest = { ...request, tool };
    if (shouldRequireApproval(tool, Boolean(request.requires_approval), permissionMode)) {
      pendingApprovals.set(request.request_id, { request: normalizedRequest, window });
      emit(buildApprovalEvent(normalizedRequest, sandboxBackend));
      return;
    }
    if (tool === "workspace.write" || tool === "workspace.edit") {
      try {
        const data = await applyWorkspaceMutation(normalizedRequest);
        client.sendToolResult({
          type: "tool.result",
          request_id: request.request_id,
          success: true,
          status: "succeeded",
          data,
        });
      } catch (error) {
        client.sendToolResult(errorResult(request, error));
      }
      return;
    }
    if (tool === "workspace.exec") {
      const result = await executeWorkspaceCommand(normalizedRequest, {
        workspaceRoot: workspace.root,
        sandbox: sandboxBackend,
        registry: commandRegistry,
      });
      client.sendToolResult(result);
      return;
    }
    try {
      const data = tool === "workspace.list"
        ? { entries: await listDirectory(workspace.root, request.path) }
        : await readTextFile(workspace.root, request.path, 2 * 1024 * 1024);
      client.sendToolResult({
        type: "tool.result",
        request_id: request.request_id,
        success: true,
        status: "succeeded",
        data,
      });
    } catch (error) {
      client.sendToolResult(errorResult(request, error));
    }
  });

  ipcMain.handle("workspace:choose", async () => {
    const result = await dialog.showOpenDialog(window, { properties: ["openDirectory"] });
    if (result.canceled || !result.filePaths[0]) return null;
    const root = await realpath(result.filePaths[0]);
    const workspace: WorkspaceRecord = {
      workspaceId: randomUUID(),
      displayName: root.split(/[\\/]/).pop() || "工作区",
      root,
      rootFingerprint: createHash("sha256").update(root).digest("hex"),
    };
    await store.saveWorkspace(workspace);
    emit({ type: "workspace.changed", workspace: { ...workspace, root: undefined } });
    return publicWorkspace(workspace);
  });

  ipcMain.handle("workspace:get", async () => publicWorkspace(await store.get()));
  ipcMain.handle("workspace:get-by-id", async (_event, workspaceId: string) => publicWorkspace(await store.getWorkspace(workspaceId)));
  ipcMain.handle("workspace:activate", async (_event, workspaceId: string | null) => {
    activeWorkspaceId = workspaceId;
    await autoConnect(workspaceId);
  });
  ipcMain.handle("artifact:download", async (_event, workspaceId: string | null, path: string) => {
    const workspace = workspaceId ? await store.getWorkspace(workspaceId) : await store.get();
    if (!workspace) throw new WorkspaceError("NO_WORKSPACE", "未选择工作区");
    return readArtifactFile(workspace.root, path);
  });
  ipcMain.handle("auth:state", async () => {
    const credentials = await store.getCredentials();
    if (!credentials?.sessionToken) return { authenticated: false };
    try {
      const response = await fetch(`${DEFAULT_BASE_URL}/api/auth/me`, {
        headers: { "X-Session-Token": credentials.sessionToken },
      });
      if (response.status === 401) {
        await store.clearCredentials();
        client.close();
        return { authenticated: false };
      }
      if (!response.ok) return { authenticated: false };
      const user = await response.json().catch(() => null) as { email?: unknown } | null;
      return { authenticated: true, email: typeof user?.email === "string" ? user.email : null };
    } catch {
      return { authenticated: false };
    }
  });
  ipcMain.handle("auth:login", async (_event, input: AuthInput) => {
    let response: Response;
    try {
      response = await fetch(`${DEFAULT_BASE_URL}/api/auth/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      });
    } catch {
      throw new Error("无法连接 Python 服务，请确认服务已启动");
    }
    if (!response.ok) throw new Error(await formatHttpError(response, "登录"));
    const data = await response.json() as { user: { id: string; email: string }; session_token: string };
    await store.setCredentials({ sessionToken: data.session_token });
    await autoConnect();
    return data.user;
  });
  ipcMain.handle("auth:register", async (_event, input: AuthInput) => {
    let response: Response;
    try {
      response = await fetch(`${DEFAULT_BASE_URL}/api/auth/register`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      });
    } catch {
      throw new Error("无法连接 Python 服务，请确认服务已启动");
    }
    if (!response.ok) throw new Error(await formatHttpError(response, "注册"));
    const data = await response.json() as { user: { id: string; email: string }; session_token: string };
    await store.setCredentials({ sessionToken: data.session_token });
    await autoConnect();
    return data.user;
  });
  ipcMain.handle("auth:logout", async () => {
    await store.clearCredentials();
    if (autoConnectTimer !== null) clearTimeout(autoConnectTimer);
    autoConnectTimer = null;
    activeWorkspaceId = null;
    client.close();
    emit({ type: "connection.status", status: "disconnected", reason: "AUTH_REQUIRED" });
  });
  ipcMain.handle("conversation:ensure", async (_event, workspaceId: string | null) => {
    const workspace = workspaceId ? await store.getWorkspace(workspaceId) : null;
    if (workspaceId && !workspace) throw new Error("当前会话的本地文件夹不可用");
    activeWorkspaceId = workspaceId;
    if (workspace) {
      await requestJson("/api/workspaces", { method: "POST", body: JSON.stringify({ workspace_id: workspace.workspaceId, display_name: workspace.displayName, local_root_alias: workspace.displayName, root_fingerprint: workspace.rootFingerprint }) });
      await autoConnect(workspaceId);
    } else {
      client.close();
    }
    const conversation = await requestJson("/api/conversations", { method: "POST", body: JSON.stringify({ workspace_id: workspaceId, title: "新会话" }) }) as { id?: unknown } | null;
    if (!isUuid(conversation?.id)) throw new Error("服务未返回有效的会话 ID，请重试");
    return conversation.id;
  });
  ipcMain.handle("conversation:list", async () => requestJson("/api/conversations"));
  ipcMain.handle("conversation:messages", async (_event, conversationId: string) => requestJson(`/api/conversations/${encodeURIComponent(conversationId)}/messages`));
  ipcMain.handle("conversation:timeline", async (_event, conversationId: string) => requestJson(`/api/conversations/${encodeURIComponent(conversationId)}/timeline`));
  ipcMain.handle("conversation:rename", async (_event, conversationId: string, title: string) => {
    await requestJson(`/api/conversations/${encodeURIComponent(conversationId)}`, { method: "PATCH", body: JSON.stringify({ title }) });
  });
  ipcMain.handle("conversation:delete", async (_event, conversationId: string) => {
    await requestJson(`/api/conversations/${encodeURIComponent(conversationId)}`, { method: "DELETE" });
  });
  ipcMain.handle("models:list", async () => modelStore.list());
  ipcMain.handle("models:catalog", async () => {
    try {
      const response = await fetch(`${DEFAULT_BASE_URL}/api/models/catalog`, { signal: AbortSignal.timeout(5_000) });
      if (!response.ok) return { providers: [], error: `模型目录加载失败：HTTP ${response.status}` };
      const data = await response.json().catch(() => null) as { providers?: unknown } | null;
      return { providers: Array.isArray(data?.providers) ? data.providers : [], error: null };
    } catch {
      return { providers: [], error: "模型目录暂不可用，已切换为手动输入" };
    }
  });
  ipcMain.handle("models:save", async (_event, input: ModelSaveInput) => modelStore.save(input));
  ipcMain.handle("models:update", async (_event, modelId: string, input: ModelSaveInput) => modelStore.update(String(modelId), input));
  ipcMain.handle("models:activate", async (_event, modelId: string | null) => modelStore.setActive(modelId));
  ipcMain.handle("models:delete", async (_event, modelId: string) => modelStore.delete(String(modelId)));
  ipcMain.handle("models:test", async (_event, input: { baseUrl: string; apiKey: string; modelId?: string }) => {
    const baseUrl = String(input?.baseUrl ?? "").trim().replace(/\/+$/, "");
    let apiKey = String(input?.apiKey ?? "").trim();
    if (!apiKey && typeof input?.modelId === "string") {
      apiKey = (await modelStore.getProfile(input.modelId))?.apiKey ?? "";
    }
    if (!/^https?:\/\/.+/.test(baseUrl)) return { ok: false, message: "接口地址必须以 http:// 或 https:// 开头" };
    if (!apiKey) return { ok: false, message: "请输入 API Key" };
    try {
      const response = await fetch(`${baseUrl}/models`, {
        headers: { Authorization: `Bearer ${apiKey}` },
        signal: AbortSignal.timeout(10_000),
      });
      if (!response.ok) return { ok: false, message: `连接失败：HTTP ${response.status}` };
      const data = await response.json().catch(() => null) as { data?: Array<{ id?: unknown }> } | null;
      const models = Array.isArray(data?.data)
        ? data.data.map((item) => (typeof item?.id === "string" ? item.id : "")).filter(Boolean)
        : [];
      return { ok: true, message: models.length ? `连接成功，可用模型 ${models.length} 个` : "连接成功", models };
    } catch (error) {
      return { ok: false, message: `无法连接：${error instanceof Error ? error.message : "未知错误"}` };
    }
  });
  ipcMain.handle("permission:get", async () => permissionMode);
  ipcMain.handle("permission:set", async (_event, mode: PermissionMode) => {
    permissionMode = await permissionStore.set(mode);
    return permissionMode;
  });
  ipcMain.handle("skills:market-list", async (_event, query: { keyword?: string; category?: string; page?: number; pageSize?: number } = {}) =>
    skillHub.listSkills({
      keyword: typeof query?.keyword === "string" ? query.keyword : "",
      category: typeof query?.category === "string" ? query.category : "",
      page: Number.isFinite(Number(query?.page)) ? Number(query.page) : 1,
      pageSize: Number.isFinite(Number(query?.pageSize)) ? Number(query.pageSize) : 20,
    })
  );
  ipcMain.handle("skills:categories", async () => skillHub.listCategories());
  ipcMain.handle("skills:market-detail", async (_event, slug: string) => skillHub.getSkill(String(slug ?? "")));
  ipcMain.handle("skills:install", async (_event, slug: string) => {
    const normalized = String(slug ?? "");
    const detail = await skillHub.getSkill(normalized);
    const bytes = await skillHub.downloadSkill(normalized);
    await skillStore.installZip(normalized, bytes, {
      name: detail.name,
      description: detail.description,
      ...(detail.version ? { version: detail.version } : {}),
    });
    return skillStore.list();
  });
  ipcMain.handle("skills:installed", async () => skillStore.list());
  ipcMain.handle("skills:toggle", async (_event, slug: string, enabled: boolean) =>
    skillStore.setEnabled(String(slug ?? ""), Boolean(enabled))
  );
  ipcMain.handle("skills:uninstall", async (_event, slug: string) => {
    const normalized = String(slug ?? "");
    const skills = await skillStore.uninstall(normalized);
    await skillSelections.removeSkill(normalized);
    return skills;
  });
  ipcMain.handle("skills:import-custom", async () => {
    const result = await dialog.showOpenDialog(window, {
      title: "选择包含 SKILL.md 的技能文件夹",
      properties: ["openDirectory"],
    });
    if (result.canceled || !result.filePaths[0]) {
      return { imported: null, skills: await skillStore.list() };
    }
    const imported = await skillStore.importDirectory(result.filePaths[0]);
    return { imported, skills: await skillStore.list() };
  });
  ipcMain.handle("skills:import-zip", async () => {
    const result = await dialog.showOpenDialog(window, {
      title: "选择技能 ZIP 文件",
      properties: ["openFile"],
      filters: [{ name: "Skill ZIP", extensions: ["zip"] }],
    });
    if (result.canceled || !result.filePaths[0]) {
      return { imported: null, skills: await skillStore.list() };
    }
    const bytes = new Uint8Array(await readFile(result.filePaths[0]));
    const imported = await skillStore.importZip(bytes);
    return { imported, skills: await skillStore.list() };
  });
  ipcMain.handle("skills:import-path", async (_event, path: string) => {
    const target = String(path ?? "");
    if (!target) throw new Error("无效的技能路径");
    const imported = await skillStore.importDirectory(target);
    return { imported, skills: await skillStore.list() };
  });
  ipcMain.handle("skills:content", async (_event, slug: string) => ({
    content: await skillStore.readContent(String(slug ?? "")),
  }));
  ipcMain.handle("skills:market-content", async (_event, slug: string) => ({
    content: readSkillMarkdownFromZip(await skillHub.downloadSkill(String(slug ?? ""))),
  }));
  ipcMain.handle("skills:selection-get", async (_event, conversationId: string) =>
    skillSelections.get(String(conversationId ?? ""))
  );
  ipcMain.handle("skills:selection-set", async (_event, conversationId: string, slugs: string[]) =>
    skillSelections.set(String(conversationId ?? ""), Array.isArray(slugs) ? slugs.filter((slug) => typeof slug === "string") : [])
  );
  const stopIfRunning = async (connectorId: string): Promise<void> => {
    const running = (await connectorRuntime.list()).some((item) => item.connectorId === connectorId && ["running", "starting", "stopping"].includes(item.status));
    if (running) await connectorRuntime.stop(connectorId);
  };

  const getMcpService = (snapshot: McpConfigSnapshot, name: string): McpServerConfig => {
    const config = Object.prototype.hasOwnProperty.call(snapshot.document.mcpServers, name)
      ? snapshot.document.mcpServers[name]
      : undefined;
    if (!config) throw new Error("MCP 服务不存在");
    return config;
  };

  const setMcpPackageInstallState = async (snapshot: McpConfigSnapshot, name: string, installState: "installing" | "ready" | "failed"): Promise<McpConfigSnapshot> => {
    const current = getMcpService(snapshot, name);
    const metadata = getMcpPackageMetadata(current);
    if (!metadata) return snapshot;
    const nextConfig = { ...current, "x-agent-workbench": { ...metadata, installState } };
    await mcpConfigStore.save({
      ...snapshot.document,
      mcpServers: { ...snapshot.document.mcpServers, [name]: nextConfig },
    });
    return readMcpConfig();
  };

  const ensureMcpPackageReady = async (snapshot: McpConfigSnapshot, name: string): Promise<McpConfigSnapshot> => {
    const config = getMcpService(snapshot, name);
    const metadata = getMcpPackageMetadata(config);
    if (!metadata || metadata.installState === "ready") return snapshot;
    const plan = metadata.install ?? await inferConnectorInstallPlan(metadata.packagePath);
    await setMcpPackageInstallState(snapshot, name, "installing");
    try {
      await ensureConnectorDependencies(metadata.packagePath, plan);
      return setMcpPackageInstallState(await readMcpConfig(), name, "ready");
    } catch (error) {
      await setMcpPackageInstallState(await readMcpConfig(), name, "failed").catch(() => undefined);
      throw error;
    }
  };

  const configResult = async (snapshot: McpConfigSnapshot) => ({
    path: mcpConfigPath,
    source: snapshot.source,
    diagnostics: snapshot.diagnostics,
    services: await runtimeViews(snapshot),
    mtimeMs: snapshot.mtimeMs,
  });

  ipcMain.handle("connectors:config-get", async () => configResult(await readMcpConfig()));
  ipcMain.handle("connectors:config-save", async (_event, input: { source: string }) => {
    const source = typeof input?.source === "string" ? input.source : "";
    const parsed = parseMcpConfig(source);
    const previous = await readMcpConfig();
    if (parsed.diagnostics.some((diagnostic) => diagnostic.severity === "error")) {
      return {
        diagnostics: parsed.diagnostics,
        services: await runtimeViews(previous),
        mtimeMs: previous.mtimeMs,
      };
    }

    for (const [name, oldConfig] of Object.entries(previous.document.mcpServers)) {
      const nextConfig = parsed.document.mcpServers[name];
      if (!nextConfig || JSON.stringify(oldConfig) !== JSON.stringify(nextConfig)) await stopIfRunning(mcpServerId(name));
    }
    await mcpConfigStore.saveParsed(parsed);
    const state = await mcpStateStore.list();
    for (const name of Object.keys(state)) {
      if (!Object.prototype.hasOwnProperty.call(parsed.document.mcpServers, name)) await mcpStateStore.delete(name);
    }
    return {
      diagnostics: parsed.diagnostics,
      services: await runtimeViews(await readMcpConfig()),
      mtimeMs: (await mcpConfigStore.read()).mtimeMs,
    };
  });
  ipcMain.handle("connectors:config-test", async (_event, input: { name: string }) => {
    const name = String(input?.name ?? "");
    let snapshot = await readMcpConfig();
    snapshot = await ensureMcpPackageReady(snapshot, name);
    const target = await targetForMcpService(name, getMcpService(snapshot, name), snapshot.diagnostics);
    const started = await connectorRuntime.start(target);
    return started.status === "running" ? connectorRuntime.stop(target.id) : started;
  });
  ipcMain.handle("connectors:config-enable", async (_event, input: { name: string }) => {
    const name = String(input?.name ?? "");
    let snapshot = await readMcpConfig();
    snapshot = await ensureMcpPackageReady(snapshot, name);
    const target = await targetForMcpService(name, getMcpService(snapshot, name), snapshot.diagnostics);
    await connectorRuntime.start(target);
    await mcpStateStore.set(name, true);
    return runtimeViews();
  });
  ipcMain.handle("connectors:config-disable", async (_event, input: { name: string }) => {
    const name = String(input?.name ?? "");
    await readMcpConfig().then((snapshot) => getMcpService(snapshot, name));
    await stopIfRunning(mcpServerId(name));
    await mcpStateStore.set(name, false);
    return runtimeViews();
  });
  ipcMain.handle("connectors:config-import", async () => {
    const result = await dialog.showOpenDialog(window, {
      title: "导入 MCP JSON 配置",
      properties: ["openFile"],
      filters: [{ name: "MCP JSON", extensions: ["json"] }],
    });
    if (result.canceled || !result.filePaths[0]) {
      const current = await readMcpConfig();
      return configResult(current);
    }
    const source = await readFile(result.filePaths[0], "utf8");
    const parsed = parseMcpConfig(source);
    const services = Object.entries(parsed.document.mcpServers).map(([name, config]) => {
      let target: ConnectorRuntimeTarget | null = null;
      try {
        target = normalizeMcpServer(name, config);
      } catch {
        // 仅返回不含 secret 值的预览服务。
      }
      return {
        id: mcpServerId(name),
        name,
        source: "remote" as const,
        ...(target?.transport ? { transport: target.transport } : {}),
      };
    });
    const current = await readMcpConfig();
    return { path: mcpConfigPath, source, diagnostics: parsed.diagnostics, services, mtimeMs: current.mtimeMs };
  });
  ipcMain.handle("connectors:config-export", async (_event, input?: { source?: string }) => {
    const snapshot = await readMcpConfig();
    let document = snapshot.document;
    if (typeof input?.source === "string") {
      const parsed = parseMcpConfig(input.source);
      if (parsed.diagnostics.some((diagnostic) => diagnostic.severity === "error")) throw new Error("MCP config contains validation errors");
      document = parsed.document;
    }
    const result = await dialog.showSaveDialog(window, {
      title: "导出 MCP JSON 配置",
      defaultPath: mcpConfigPath,
      filters: [{ name: "MCP JSON", extensions: ["json"] }],
    });
    if (result.canceled || !result.filePath) return null;
    await writeFile(result.filePath, mcpConfigStore.exportSource(document, true), { mode: 0o600 });
    return { path: result.filePath };
  });
  ipcMain.handle("connectors:config-secret-set", async (_event, input: { ref: string; value: string }) => {
    const ref = String(input?.ref ?? "");
    const value = typeof input?.value === "string" ? input.value : "";
    await connectorSecrets.set(ref, value);
    return { ref };
  });

  ipcMain.handle("connectors:runtime-list", async () => runtimeViews());
  ipcMain.handle("connectors:list", async () => runtimeViews());
  ipcMain.handle("connectors:logs", async (_event, connectorId: string) => connectorRuntime.logs(String(connectorId ?? "")));
  ipcMain.handle("connectors:import-package", async () => {
    const result = await dialog.showOpenDialog(window, {
      title: "选择 MCP 代码包",
      properties: ["openFile"],
      filters: [{ name: "MCP Package", extensions: ["zip"] }],
    });
    if (result.canceled || !result.filePaths[0]) return { analysisId: null, analysis: null };
    const bytes = new Uint8Array(await readFile(result.filePaths[0]));
    const analysis = analyzeConnectorPackage(bytes);
    const analysisId = randomUUID();
    pendingConnectorImports.set(analysisId, { bytes, analysis, createdAt: Date.now() });
    return { analysisId, analysis };
  });
  ipcMain.handle("connectors:import-confirm", async (_event, input: { analysisId: string; name: string; candidate: PackageCandidate; env?: Record<string, string>; envMeta?: PackageEnvField[] }) => {
    const pending = pendingConnectorImports.get(String(input?.analysisId ?? ""));
    if (!pending || Date.now() - pending.createdAt > 10 * 60 * 1000) {
      pendingConnectorImports.delete(String(input?.analysisId ?? ""));
      throw new Error("连接器导入确认已过期");
    }
    const candidate = normalizePackageCandidate(input.candidate);
    const id = randomUUID();
    const packagePath = await installConnectorPackage(pending.bytes, id, app.getPath("userData"));
    const values = input.env ?? {};
    const envMeta = Array.isArray(input.envMeta) ? input.envMeta : pending.analysis.env;
    const seenEnvNames = new Set<string>();
    for (const item of envMeta) {
      if (!item || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(item.name) || seenEnvNames.has(item.name)) throw new Error("环境变量名称无效或重复");
      seenEnvNames.add(item.name);
    }
    const missingRequired = envMeta
      .filter((item) => item.required && !(Object.prototype.hasOwnProperty.call(values, item.name) ? values[item.name] : item.defaultValue)?.trim())
      .map((item) => item.name);
    if (missingRequired.length) throw new Error(`请填写必填环境变量：${missingRequired.join("、")}`);
    const env: Record<string, ConnectorEnvValue> = {};
    for (const item of envMeta) {
      const value = Object.prototype.hasOwnProperty.call(values, item.name) ? values[item.name] : item.defaultValue;
      if (value === undefined || value === "") continue;
      env[item.name] = item.secret ? { secretRef: await connectorSecrets.put(value) } : value;
    }
    const name = String(input.name ?? "").trim();
    const snapshot = await readMcpConfig();
    if (snapshot.diagnostics.some((diagnostic) => diagnostic.severity === "error")) throw new Error("当前 mcp.json 存在错误，请修复后再导入");
    if (Object.prototype.hasOwnProperty.call(snapshot.document.mcpServers, name)) throw new Error("MCP 服务名称已存在");
    const config = Object.create(null) as McpServerConfig;
    config.command = candidate.command;
    config.args = [...candidate.args];
    config.cwd = candidate.cwd;
    if (Object.keys(env).length > 0) {
      config.env = Object.fromEntries(Object.entries(env).map(([key, value]) => [key, typeof value === "string" ? value : `\${secret:${value.secretRef}}`]));
    }
    if (candidate.path) config.path = candidate.path;
    config["x-agent-workbench"] = {
      source: "package",
      packagePath,
      runtime: pending.analysis.runtime,
      transport: candidate.transport,
      installState: "not-installed",
      ...(pending.analysis.install ? { install: pending.analysis.install } : {}),
      ...(envMeta.length ? { envSchema: envMeta.map((item) => ({ ...item })) } : {}),
      ...(candidate.portEnv ? { portEnv: candidate.portEnv } : {}),
    };
    await mcpConfigStore.save({
      ...snapshot.document,
      mcpServers: { ...snapshot.document.mcpServers, [name]: config },
    });
    await mcpStateStore.set(name, false);
    pendingConnectorImports.delete(input.analysisId);
    return runtimeViews().then((views) => ({ record: views.find((view) => view.name === name) ?? null, analysis: pending.analysis }));
  });
  ipcMain.handle("connectors:add-remote", async (_event, input: { name: string; url: string; transport?: "streamable-http" | "sse"; path?: string; token?: string; headers?: ConnectorHeaderInput[] }) => {
    const records = await connectorStore.addRemote(input);
    const record = records.at(-1) as ConnectorRecord;
    await connectorRuntime.start(await targetForRecord(record));
    return runtimeViews();
  });
  ipcMain.handle("connectors:update", async (_event, input: { id: string; name: string; url: string; transport?: "streamable-http" | "sse"; path?: string; token?: string; headers?: ConnectorHeaderInput[] }) => {
    const current = await connectorStore.getRecord(String(input?.id ?? ""));
    if (!current) throw new Error("连接器不存在");
    await stopIfRunning(current.id);
    const records = await connectorStore.updateRecord(current.id, input);
    const updated = records.find((record) => record.id === current.id) as ConnectorRecord;
    if (updated.desiredEnabled) await connectorRuntime.start(await targetForRecord(updated));
    return runtimeViews();
  });
  ipcMain.handle("connectors:enable", async (_event, connectorId: string) => {
    const id = String(connectorId ?? "");
    const current = await connectorStore.getRecord(id);
    if (!current) throw new Error("连接器不存在");
    if (current.source === "package" && current.package) {
      const plan = current.package.install ?? await inferConnectorInstallPlan(current.package.packagePath);
      await connectorStore.setPackageInstallState(id, "installing");
      try {
        await ensureConnectorDependencies(current.package.packagePath, plan);
        await connectorStore.setPackageInstallState(id, "ready");
      } catch (error) {
        await connectorStore.setPackageInstallState(id, "failed").catch(() => undefined);
        throw error;
      }
    }
    const records = await connectorStore.setDesiredEnabled(id, true);
    const record = records.find((item) => item.id === id);
    if (!record) throw new Error("连接器不存在");
    await connectorRuntime.start(await targetForRecord(record));
    return runtimeViews();
  });
  ipcMain.handle("connectors:disable", async (_event, connectorId: string) => {
    await stopIfRunning(String(connectorId ?? ""));
    await connectorStore.setDesiredEnabled(String(connectorId ?? ""), false);
    return runtimeViews();
  });
  ipcMain.handle("connectors:remove", async (_event, connectorId: string) => {
    const record = await connectorStore.getRecord(String(connectorId ?? ""));
    if (!record) throw new Error("连接器不存在");
    await stopIfRunning(record.id);
    const records = await connectorStore.removeRecord(record.id);
    await connectorSelections.removeConnector(record.id);
    if (record.package?.packagePath) await rm(join(app.getPath("userData"), "connectors", record.id), { recursive: true, force: true });
    return records;
  });
  ipcMain.handle("connectors:selection-get", async (_event, conversationId: string) =>
    connectorSelections.get(String(conversationId ?? ""))
  );
  ipcMain.handle("connectors:selection-set", async (_event, conversationId: string, ids: string[]) =>
    connectorSelections.set(String(conversationId ?? ""), Array.isArray(ids) ? ids.filter((id) => typeof id === "string") : [])
  );
  ipcMain.handle("agent:send", async (_event, input: SendMessageInput) => {
    if (!isUuid(input?.conversationId)) throw new Error("当前会话 ID 无效，请新建会话后重试");
    const requested = Array.isArray(input.skillSlugs)
      ? Array.from(new Set(input.skillSlugs.filter((slug): slug is string => typeof slug === "string" && slug.length > 0)))
      : [];
    const skills: Array<{ name: string; content: string }> = [];
    const applied: string[] = [];
    for (const slug of requested) {
      const record = await skillStore.get(slug).catch(() => null);
      if (!record?.enabled) continue;
      try {
        skills.push({ name: record.name, content: await skillStore.readContent(record.slug) });
        applied.push(record.slug);
      } catch {
        // 读取失败的技能跳过，其余技能继续注入
      }
    }
    if (Array.isArray(input.skillSlugs)) await skillSelections.set(input.conversationId, applied);
    const allConnectorViews = await runtimeViews();
    const requestedIds = Array.isArray(input.connectorIds)
      ? Array.from(new Set(input.connectorIds.filter((id): id is string => typeof id === "string" && id.length > 0)))
      : Array.isArray(input.connectorNames)
        ? allConnectorViews.filter((connector) => input.connectorNames?.includes(connector.name) && connector.id).map((connector) => connector.id as string)
        : [];
    const requestedIdSet = new Set(requestedIds);
    const selectedViews = allConnectorViews.filter((connector) => connector.id && requestedIdSet.has(connector.id) && connector.status === "running");
    if (Array.isArray(input.connectorIds) || Array.isArray(input.connectorNames)) await connectorSelections.set(input.conversationId, selectedViews.flatMap((connector) => connector.id ? [connector.id] : []));
    const connectorPayload = selectedViews.map((connector) => ({
      id: connector.id as string,
      name: connector.name,
      source: connector.source === "package" ? "package" as const : "remote" as const,
      transport: connector.transport ?? "streamable-http" as const,
      ...(connector.remote?.url ? { url: connector.remote.url } : {}),
    }));
    const activeModel = await modelStore.getActive();
    const payload = activeModel
      ? {
          content: input.content,
          model: {
            base_url: activeModel.baseUrl,
            api_key: activeModel.apiKey,
            model_name: activeModel.model,
            context_window_tokens: activeModel.contextWindowTokens,
          },
          ...(skills.length ? { skills } : {}),
          ...(connectorPayload.length ? { connectors: connectorPayload } : {}),
          permission_mode: permissionMode,
          execution_mode: input.executionMode ?? "auto",
        }
      : { content: input.content, ...(skills.length ? { skills } : {}), ...(connectorPayload.length ? { connectors: connectorPayload } : {}), permission_mode: permissionMode, execution_mode: input.executionMode ?? "auto" };
    return requestJson(`/api/conversations/${encodeURIComponent(input.conversationId)}/runs`, { method: "POST", body: JSON.stringify(payload) });
  });
  ipcMain.handle("agent:pending-approval", async (_event, runId: string) => {
    if (!isUuid(runId)) return null;
    for (const pending of pendingApprovals.values()) {
      if (pending.request.run_id === runId) {
        return buildApprovalEvent(pending.request, sandboxBackend);
      }
    }
    return null;
  });
  ipcMain.handle("agent:subscribe", async (_event, runId: string) => {
    const controller = new AbortController();
    streamControllers.get(runId)?.abort();
    streamControllers.set(runId, controller);
    void streamRunEvents(runId, controller).finally(() => streamControllers.delete(runId));
    return true;
  });
  ipcMain.handle("agent:cancel", async (_event, runId: string) => {
    if (!isUuid(runId)) throw new Error("运行 ID 无效，无法停止任务");
    for (const [requestId, pending] of pendingApprovals) {
      if (pending.request.run_id === runId) pendingApprovals.delete(requestId);
    }
    commandRegistry.cancel(runId);
    return requestJson(`/api/runs/${encodeURIComponent(runId)}/cancel`, { method: "POST" });
  });
  ipcMain.handle("agent:collaboration-decision", async (_event, runId: string, accepted: boolean) =>
    requestJson(`/api/runs/${encodeURIComponent(runId)}/collaboration/decision`, {
      method: "POST",
      body: JSON.stringify({ accepted: Boolean(accepted) }),
    })
  );
  ipcMain.handle("agent:collaboration-retry", async (_event, runId: string, taskId: string) =>
    requestJson(`/api/runs/${encodeURIComponent(runId)}/collaboration/tasks/${encodeURIComponent(taskId)}/retry`, { method: "POST" })
  );

  const streamRunEvents = async (runId: string, controller: AbortController): Promise<void> => {
    try {
      const token = await getToken();
      const response = await fetch(`${DEFAULT_BASE_URL}/api/runs/${runId}/events?token=${encodeURIComponent(token)}`, { signal: controller.signal });
      if (!response.ok || !response.body) throw new Error(`事件流连接失败：${response.status}`);
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      while (true) {
        const chunk = await reader.read();
        if (chunk.done) break;
        buffer += decoder.decode(chunk.value, { stream: true });
        const blocks = buffer.split("\n\n");
        buffer = blocks.pop() ?? "";
        for (const block of blocks) {
          const eventName = block.match(/^event: (.+)$/m)?.[1];
          const dataLine = block.match(/^data: (.+)$/m)?.[1];
          if (eventName && dataLine) emit({ type: "run.event", runId, eventName, data: JSON.parse(dataLine) });
        }
      }
    } catch (error) {
      if (!controller.signal.aborted) emit({ type: "run.event", runId, eventName: "run.failed", data: { error: error instanceof Error ? error.message : "事件流连接失败" } });
    }
  };

  const rendererReadyHandler = () => {
    rendererReady = true;
    window.webContents.send("agent:event", latestStatus);
  };
  ipcMain.on("renderer:ready", rendererReadyHandler);
  void autoConnect();

  ipcMain.handle("tool:approve", async (_event, requestId: string) => {
    const pending = pendingApprovals.get(requestId);
    if (!pending) throw new Error("操作请求已失效");
    try {
      if (pending.request.tool === "workspace.exec") {
        const workspace = await resolveApprovalWorkspace(store, pending.request.workspace_id);
        const result = await executeWorkspaceCommand(pending.request, {
          workspaceRoot: workspace.root,
          sandbox: sandboxBackend,
          registry: commandRegistry,
        });
        client.sendToolResult(result);
        pendingApprovals.delete(requestId);
        return result;
      }
      const result = await applyWorkspaceMutation(pending.request);
      client.sendToolResult({
        type: "tool.result",
        request_id: requestId,
        success: true,
        status: "succeeded",
        data: result,
      });
      pendingApprovals.delete(requestId);
      return result;
    } catch (error) {
      const result = errorResult(pending.request, error);
      client.sendToolResult(result);
      pendingApprovals.delete(requestId);
      return result;
    }
  });
  ipcMain.handle("tool:reject", (_event, requestId: string) => {
    const pending = pendingApprovals.get(requestId);
    if (!pending) return;
    client.sendToolResult({
      type: "tool.result",
      request_id: requestId,
      success: false,
      status: "rejected",
      error_code: "USER_REJECTED",
      error_message:
        pending.request.tool === "workspace.exec" ? "用户拒绝了命令执行" : "用户拒绝了本地修改",
    });
    pendingApprovals.delete(requestId);
  });
  ipcMain.handle("preview:html", async (_event, html: string) => showHtmlPreviewWindow(window, html));

  return () => {
    for (const channel of ["workspace:choose", "workspace:get", "workspace:get-by-id", "workspace:activate", "artifact:download", "auth:state", "auth:login", "auth:register", "auth:logout", "conversation:ensure", "conversation:list", "conversation:messages", "conversation:timeline", "conversation:rename", "conversation:delete", "models:list", "models:catalog", "models:save", "models:update", "models:activate", "models:delete", "models:test", "permission:get", "permission:set", "skills:market-list", "skills:categories", "skills:market-detail", "skills:install", "skills:installed", "skills:toggle", "skills:uninstall", "skills:import-custom", "skills:import-zip", "skills:import-path", "skills:content", "skills:market-content", "skills:selection-get", "skills:selection-set", "connectors:config-get", "connectors:config-save", "connectors:config-test", "connectors:config-enable", "connectors:config-disable", "connectors:config-import", "connectors:config-export", "connectors:config-secret-set", "connectors:list", "connectors:runtime-list", "connectors:logs", "connectors:import-package", "connectors:import-confirm", "connectors:add-remote", "connectors:add", "connectors:update", "connectors:enable", "connectors:disable", "connectors:remove", "connectors:selection-get", "connectors:selection-set", "agent:send", "agent:subscribe", "agent:cancel", "agent:collaboration-decision", "agent:collaboration-retry", "tool:approve", "tool:reject", "preview:html"]) {
      ipcMain.removeHandler(channel);
    }
    ipcMain.removeListener("renderer:ready", rendererReadyHandler);
    if (autoConnectTimer !== null) clearTimeout(autoConnectTimer);
    commandRegistry.cancelAll();
    for (const controller of streamControllers.values()) controller.abort();
    if (mcpWatchTimer !== null) clearTimeout(mcpWatchTimer);
    if (mcpWatcherStarted) unwatchFile(mcpConfigPath, mcpWatcher);
    mcpWatcherStarted = false;
    client.close();
    shutdownConnectorRuntime = null;
  };
}
