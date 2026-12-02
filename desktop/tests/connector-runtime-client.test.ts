// @vitest-environment node
import { describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({
  contextBridge: { exposeInMainWorld: vi.fn() },
  ipcRenderer: { invoke: vi.fn(), on: vi.fn(), removeListener: vi.fn(), send: vi.fn() },
  webUtils: { getPathForFile: vi.fn() },
}));

import { createConnectorRuntimeClient } from "../src/main/connector-runtime-client";
import { createRendererApi } from "../src/preload/index";

describe("connector runtime client", () => {
  it("serializes targets for the server and maps runtime views", async () => {
    const request = vi.fn(async (path: string, init?: RequestInit) => {
      if (path.endsWith("/start")) return { connector_id: "local-1", status: "running", tool_count: 3 };
      if (path === "/api/connectors/runtime") return [{ connector_id: "local-1", status: "closed", tool_count: 0 }];
      return { connector_id: "local-1", logs: ["api_key=[REDACTED]"] };
    });
    const client = createConnectorRuntimeClient(request);

    await expect(client.start({
      id: "local-1",
      name: "DeepSeek",
      source: "package",
      transport: "stdio",
      command: "node",
      args: ["dist/index.js"],
      cwd: "/tmp/deepseek",
      env: { DEEPSEEK_API_KEY: "secret" },
      headers: { "X-Organization": "demo" },
    })).resolves.toMatchObject({ connectorId: "local-1", status: "running", toolCount: 3 });
    expect(request.mock.calls[0][0]).toBe("/api/connectors/runtime/start");
    const init = (request.mock.calls as unknown as Array<[string, RequestInit?]>)[0]?.[1];
    expect(JSON.parse(String(init?.body))).toMatchObject({
      id: "local-1",
      transport: "stdio",
      command: "node",
      env: { DEEPSEEK_API_KEY: "secret" },
      headers: { "X-Organization": "demo" },
    });

    await expect(client.list()).resolves.toEqual([{ connectorId: "local-1", status: "closed", toolCount: 0 }]);
    await expect(client.logs("local-1")).resolves.toEqual(["api_key=[REDACTED]"]);
  });

  it("serializes remote MCP paths and resolved headers without dropping the path", async () => {
    const request = vi.fn(async () => ({ connector_id: "remote-1", status: "running", tool_count: 1 }));
    const client = createConnectorRuntimeClient(request);

    await client.start({
      id: "remote-1",
      name: "Search",
      source: "remote",
      transport: "sse",
      url: "https://example.com/base",
      path: "/mcp",
      headers: { Authorization: "Bearer resolved-token", "X-Org": "demo" },
    });

    const init = (request.mock.calls as unknown as Array<[string, RequestInit?]>)[0]?.[1];
    expect(JSON.parse(String(init?.body))).toMatchObject({
      source: "remote",
      transport: "sse",
      url: "https://example.com/base",
      path: "/mcp",
      headers: { Authorization: "Bearer resolved-token", "X-Org": "demo" },
    });
  });

  it("exposes MCP JSON config IPC methods without resolving secret values", async () => {
    const invoke = vi.fn(async (channel: string) => {
      if (channel === "connectors:config-get") {
        return { path: "/tmp/mcp.json", source: '{"mcpServers":{"search":{"headers":{"Authorization":"Bearer ${secret:token}"}}}}', diagnostics: [], services: [], mtimeMs: 1 };
      }
      return undefined;
    });
    const renderer = {
      invoke,
      send: vi.fn(),
      on: vi.fn(),
      removeListener: vi.fn(),
    } as any;
    const api = createRendererApi(renderer);

    const config = await api.getMcpConfig();
    await api.saveMcpConfig('{"mcpServers":{}}');
    await api.testMcpConfigService("search");
    await api.enableMcpConfigService("search");
    await api.disableMcpConfigService("search");
    await api.importMcpConfig();
    await api.exportMcpConfig();
    await api.setMcpSecret("token", "secret-value");

    expect(config.source).toContain("${secret:token}");
    expect(config.source).not.toContain("secret-value");
    expect(invoke.mock.calls.map(([channel]) => channel)).toEqual([
      "connectors:config-get",
      "connectors:config-save",
      "connectors:config-test",
      "connectors:config-enable",
      "connectors:config-disable",
      "connectors:config-import",
      "connectors:config-export",
      "connectors:config-secret-set",
    ]);
    expect(invoke.mock.calls[1]).toEqual(["connectors:config-save", { source: '{"mcpServers":{}}' }]);
    expect(invoke.mock.calls[2]).toEqual(["connectors:config-test", { name: "search" }]);
    expect(invoke.mock.calls[7]).toEqual(["connectors:config-secret-set", { ref: "token", value: "secret-value" }]);
  });
});
