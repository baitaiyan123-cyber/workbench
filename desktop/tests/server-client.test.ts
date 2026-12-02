import { afterEach, describe, expect, it, vi } from "vitest";

import { createToolRequest, normalizeToolName } from "../src/main/server-client";
import { readJsonResponse } from "../src/main/http-response";

class FakeSocket {
  static OPEN = 1;
  static instances: FakeSocket[] = [];

  readyState = 0;
  sent: string[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  onclose: (() => void) | null = null;

  constructor(public url: URL) {
    FakeSocket.instances.push(this);
  }

  open(): void {
    this.readyState = FakeSocket.OPEN;
    this.onopen?.();
  }

  send(data: string): void {
    this.sent.push(data);
  }

  close(): void {
    this.readyState = 3;
    this.onclose?.();
  }
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("服务端工作区工具客户端", () => {
  it("为每个工作区请求生成唯一 request_id", () => {
    const first = createToolRequest("fs.read", "main.py");
    const second = createToolRequest("fs.read", "main.py");

    expect(first.request_id).not.toBe(second.request_id);
    expect(first.tool).toBe("workspace.read");
  });

  it("规范化旧工具名", () => {
    expect(normalizeToolName("fs.read")).toBe("workspace.read");
    expect(normalizeToolName("workspace.write")).toBe("workspace.write");
  });

  it("使用固定服务地址并且断线后不重放工具请求", async () => {
    const { ServerClient } = await import("../src/main/server-client");
    const client = new ServerClient();

    expect(client.defaultBaseUrl).toBe("http://127.0.0.1:8090");
    expect(client.shouldReplayToolRequest("req-1")).toBe(false);
  });

  it("工具通道断开时暂存结果并在重连后补发", async () => {
    vi.useFakeTimers();
    FakeSocket.instances = [];
    vi.stubGlobal("WebSocket", FakeSocket);
    const { ServerClient } = await import("../src/main/server-client");
    const client = new ServerClient();
    client.connect("token", "workspace-1");

    const first = FakeSocket.instances[0];
    first.open();
    client.sendToolResult({
      type: "tool.result",
      request_id: "req-1",
      success: true,
      status: "succeeded",
    });
    expect(first.sent).toHaveLength(1);

    first.close();
    client.sendToolResult({
      type: "tool.result",
      request_id: "req-2",
      success: true,
      status: "succeeded",
    });
    expect(FakeSocket.instances).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(500);
    expect(FakeSocket.instances).toHaveLength(2);
    const second = FakeSocket.instances[1];
    second.open();

    expect(second.sent).toHaveLength(1);
    expect(JSON.parse(second.sent[0]).request_id).toBe("req-2");
  });

  it("204 删除响应没有响应体时返回 undefined", async () => {
    const response = new Response(null, { status: 204 });

    await expect(readJsonResponse(response)).resolves.toBeUndefined();
  });
});

