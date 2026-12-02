export type WorkspaceToolName = "workspace.list" | "workspace.read" | "workspace.write" | "workspace.edit" | "workspace.exec";
export type LegacyToolName = "fs.list" | "fs.read" | "fs.write" | "fs.edit" | "fs.exec";

const TOOL_ALIASES: Record<LegacyToolName, WorkspaceToolName> = {
  "fs.list": "workspace.list",
  "fs.read": "workspace.read",
  "fs.write": "workspace.write",
  "fs.edit": "workspace.edit",
  "fs.exec": "workspace.exec",
};

const WORKSPACE_TOOLS = new Set<WorkspaceToolName>([
  "workspace.list",
  "workspace.read",
  "workspace.write",
  "workspace.edit",
  "workspace.exec",
]);

export function normalizeToolName(tool: WorkspaceToolName | LegacyToolName): WorkspaceToolName {
  const normalized = TOOL_ALIASES[tool as LegacyToolName] ?? tool;
  if (!WORKSPACE_TOOLS.has(normalized as WorkspaceToolName)) throw new Error(`未知工作区工具：${tool}`);
  return normalized as WorkspaceToolName;
}

export type ToolRequest = {
  type: "tool.request";
  request_id: string;
  run_id: string;
  workspace_id: string;
  tool: WorkspaceToolName | LegacyToolName;
  path: string;
  arguments?: Record<string, unknown>;
  expected_hash?: string;
  patch?: string;
  command?: string;
  cwd?: string;
  timeout_ms?: number;
  requires_approval?: boolean;
};

export type ToolResult = {
  type: "tool.result";
  request_id: string;
  success: boolean;
  status: string;
  data?: Record<string, unknown>;
  error_code?: string;
  error_message?: string;
};

export const DEFAULT_BASE_URL = "http://127.0.0.1:8090";

export function createToolRequest(tool: ToolRequest["tool"], path: string): ToolRequest {
  return {
    type: "tool.request",
    request_id: crypto.randomUUID(),
    run_id: "",
    workspace_id: "",
    tool: normalizeToolName(tool),
    path,
  };
}

export class ServerClient {
  private socket: WebSocket | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private toolRequestListener: ((request: ToolRequest) => void) | null = null;
  private statusListener: ((status: "connecting" | "connected" | "disconnected", reason?: string) => void) | null = null;
  private connectionArgs: { baseUrl: string; token: string; workspaceId: string } | null = null;
  private retryAttempt = 0;
  private manuallyClosed = false;
  private resultOutbox: ToolResult[] = [];

  get defaultBaseUrl(): string {
    return DEFAULT_BASE_URL;
  }

  onToolRequest(listener: (request: ToolRequest) => void): void {
    this.toolRequestListener = listener;
  }

  onStatus(listener: (status: "connecting" | "connected" | "disconnected", reason?: string) => void): void {
    this.statusListener = listener;
  }

  connect(token: string, workspaceId: string, baseUrl = DEFAULT_BASE_URL): void {
    this.manuallyClosed = false;
    this.retryAttempt = 0;
    if (this.connectionArgs?.workspaceId !== workspaceId) this.resultOutbox = [];
    this.connectionArgs = { baseUrl, token, workspaceId };
    this.openSocket();
  }

  private openSocket(): void {
    const args = this.connectionArgs;
    if (!args || this.manuallyClosed) return;
    this.statusListener?.("connecting");
    const url = new URL("/api/ws/tools", args.baseUrl);
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    url.searchParams.set("token", args.token);
    url.searchParams.set("workspace_id", args.workspaceId);
    try {
      this.socket = new WebSocket(url);
      this.socket.onopen = () => {
        this.retryAttempt = 0;
        this.statusListener?.("connected");
        this.flushResultOutbox();
      };
      this.socket.onmessage = (event) => {
        const message = JSON.parse(String(event.data)) as { type: string };
        if (message.type === "tool.request") {
          const request = message as ToolRequest;
          this.toolRequestListener?.({ ...request, tool: normalizeToolName(request.tool) });
        }
      };
      this.socket.onerror = () => this.statusListener?.("disconnected", "SERVICE_UNAVAILABLE");
      this.socket.onclose = () => {
        this.socket = null;
        if (this.manuallyClosed) return;
        this.statusListener?.("disconnected", "SERVICE_UNAVAILABLE");
        this.scheduleReconnect();
      };
    } catch {
      this.statusListener?.("disconnected", "SERVICE_UNAVAILABLE");
      this.scheduleReconnect();
    }
  }

  private scheduleReconnect(): void {
    if (!this.connectionArgs || this.manuallyClosed || this.reconnectTimer !== null) return;
    const delay = Math.min(500 * 2 ** this.retryAttempt, 10_000);
    this.retryAttempt += 1;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.openSocket();
    }, delay);
  }

  shouldReplayToolRequest(_requestId: string): boolean {
    return false;
  }

  sendToolResult(result: ToolResult): void {
    if (this.socket?.readyState !== WebSocket.OPEN) {
      this.resultOutbox.push(result);
      return;
    }
    this.socket.send(JSON.stringify(result));
  }

  private flushResultOutbox(): void {
    if (this.socket?.readyState !== WebSocket.OPEN || this.resultOutbox.length === 0) return;
    const pending = this.resultOutbox;
    this.resultOutbox = [];
    for (const result of pending) {
      this.socket.send(JSON.stringify(result));
    }
  }

  close(): void {
    this.manuallyClosed = true;
    this.connectionArgs = null;
    this.resultOutbox = [];
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
    this.socket?.close();
    this.socket = null;
  }
}

