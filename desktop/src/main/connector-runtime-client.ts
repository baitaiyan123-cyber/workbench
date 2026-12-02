import type { ConnectorRuntimeTarget, ConnectorRuntimeView } from "./connector-types";

export type ConnectorRuntimeClient = {
  list(): Promise<ConnectorRuntimeView[]>;
  start(target: ConnectorRuntimeTarget): Promise<ConnectorRuntimeView>;
  stop(connectorId: string): Promise<ConnectorRuntimeView>;
  logs(connectorId: string): Promise<string[]>;
  shutdown(): Promise<void>;
};

type RuntimeRequest = (path: string, init?: RequestInit) => Promise<any>;

function parseRuntimeView(value: any): ConnectorRuntimeView {
  return {
    connectorId: String(value?.connector_id ?? ""),
    status: value?.status,
    ...(typeof value?.pid === "number" ? { pid: value.pid } : {}),
    ...(typeof value?.port === "number" ? { port: value.port } : {}),
    toolCount: Number(value?.tool_count ?? 0),
    ...(typeof value?.started_at === "string" ? { startedAt: value.started_at } : {}),
    ...(typeof value?.last_health_at === "string" ? { lastHealthAt: value.last_health_at } : {}),
    ...(typeof value?.last_error === "string" ? { lastError: value.last_error } : {}),
  };
}

function serializeTarget(target: ConnectorRuntimeTarget): Record<string, unknown> {
  return {
    id: target.id,
    name: target.name,
    source: target.source,
    transport: target.transport,
    ...(target.url ? { url: target.url } : {}),
    ...(target.bearerToken ? { bearer_token: target.bearerToken } : {}),
    ...(target.headers ? { headers: target.headers } : {}),
    ...(target.command ? { command: target.command } : {}),
    ...(target.args ? { args: target.args } : {}),
    ...(target.cwd ? { cwd: target.cwd } : {}),
    ...(target.env ? { env: target.env } : {}),
    ...(target.portEnv ? { port_env: target.portEnv } : {}),
    ...(target.path ? { path: target.path } : {}),
  };
}

export function createConnectorRuntimeClient(request: RuntimeRequest): ConnectorRuntimeClient {
  return {
    async list() {
      const values = await request("/api/connectors/runtime");
      return Array.isArray(values) ? values.map(parseRuntimeView) : [];
    },
    async start(target) {
      return parseRuntimeView(await request("/api/connectors/runtime/start", {
        method: "POST",
        body: JSON.stringify(serializeTarget(target)),
      }));
    },
    async stop(connectorId) {
      return parseRuntimeView(await request(`/api/connectors/runtime/stop/${encodeURIComponent(connectorId)}`, { method: "POST" }));
    },
    async logs(connectorId) {
      const response = await request(`/api/connectors/runtime/${encodeURIComponent(connectorId)}/logs`);
      return Array.isArray(response?.logs) ? response.logs.filter((item: unknown): item is string => typeof item === "string") : [];
    },
    async shutdown() {
      await request("/api/connectors/runtime/shutdown", { method: "POST" });
    },
  };
}
