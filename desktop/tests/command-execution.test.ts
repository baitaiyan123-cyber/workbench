import { describe, expect, it, vi } from "vitest";

import {
  CommandRegistry,
  executeWorkspaceCommand,
} from "../src/main/command-execution";
import { normalizeToolName, type ToolRequest } from "../src/main/server-client";
import type {
  CommandResult,
  RunSandboxedCommandOptions,
} from "../src/main/command-sandbox";

function createRequest(overrides: Partial<ToolRequest> = {}): ToolRequest {
  return {
    type: "tool.request",
    request_id: "req-1",
    run_id: "run-1",
    workspace_id: "ws-1",
    tool: "workspace.exec",
    path: ".",
    arguments: {},
    command: "echo hello",
    cwd: ".",
    timeout_ms: 5000,
    ...overrides,
  };
}

function createResult(overrides: Partial<CommandResult> = {}): CommandResult {
  return {
    stdout: "hello\n",
    stderr: "",
    exitCode: 0,
    durationMs: 12,
    truncated: false,
    timedOut: false,
    cancelled: false,
    sandbox: "seatbelt",
    ...overrides,
  };
}

describe("命令执行工具名", () => {
  it("workspace.exec 是合法的工作区工具", () => {
    expect(normalizeToolName("workspace.exec")).toBe("workspace.exec");
  });
});

describe("工作区命令执行", () => {
  it("把成功结果映射为 tool.result", async () => {
    const execute = vi.fn(async () => createResult());
    const result = await executeWorkspaceCommand(createRequest(), {
      workspaceRoot: "/tmp/workspace",
      sandbox: "seatbelt",
      registry: new CommandRegistry(),
      execute,
    });

    expect(execute).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceRoot: "/tmp/workspace",
        command: "echo hello",
        cwd: ".",
        timeoutMs: 5000,
        backend: "seatbelt",
      }),
    );
    expect(result).toMatchObject({
      type: "tool.result",
      request_id: "req-1",
      success: true,
      status: "succeeded",
      data: {
        stdout: "hello\n",
        stderr: "",
        exit_code: 0,
        duration_ms: 12,
        truncated: false,
        sandbox: "seatbelt",
        command: "echo hello",
        cwd: ".",
      },
    });
  });

  it("非零退出码映射为失败并保留输出", async () => {
    const result = await executeWorkspaceCommand(createRequest(), {
      workspaceRoot: "/tmp/workspace",
      sandbox: "seatbelt",
      registry: new CommandRegistry(),
      execute: async () => createResult({ exitCode: 2, stderr: "boom\n" }),
    });

    expect(result.success).toBe(false);
    expect(result.status).toBe("failed");
    expect(result.error_code).toBe("COMMAND_FAILED");
    expect(result.error_message).toContain("2");
    expect(result.data).toMatchObject({ exit_code: 2, stderr: "boom\n" });
  });

  it("超时映射为 TIMEOUT", async () => {
    const result = await executeWorkspaceCommand(createRequest(), {
      workspaceRoot: "/tmp/workspace",
      sandbox: "seatbelt",
      registry: new CommandRegistry(),
      execute: async () => createResult({ exitCode: null, timedOut: true }),
    });

    expect(result.success).toBe(false);
    expect(result.status).toBe("failed");
    expect(result.error_code).toBe("TIMEOUT");
    expect(result.error_message).toContain("超时");
  });

  it("取消映射为 cancelled", async () => {
    const result = await executeWorkspaceCommand(createRequest(), {
      workspaceRoot: "/tmp/workspace",
      sandbox: "seatbelt",
      registry: new CommandRegistry(),
      execute: async () => createResult({ exitCode: null, cancelled: true }),
    });

    expect(result.success).toBe(false);
    expect(result.status).toBe("cancelled");
    expect(result.error_code).toBe("CANCELLED");
  });

  it("沙箱不可用时拒绝执行", async () => {
    const execute = vi.fn(async () => createResult());
    const result = await executeWorkspaceCommand(createRequest(), {
      workspaceRoot: "/tmp/workspace",
      sandbox: "unavailable",
      registry: new CommandRegistry(),
      execute,
    });

    expect(execute).not.toHaveBeenCalled();
    expect(result.success).toBe(false);
    expect(result.error_code).toBe("SANDBOX_UNAVAILABLE");
  });

  it("缺少命令时返回 INVALID_COMMAND", async () => {
    const execute = vi.fn(async () => createResult());
    const result = await executeWorkspaceCommand(
      createRequest({ command: undefined, arguments: {} }),
      {
        workspaceRoot: "/tmp/workspace",
        sandbox: "seatbelt",
        registry: new CommandRegistry(),
        execute,
      },
    );

    expect(execute).not.toHaveBeenCalled();
    expect(result.success).toBe(false);
    expect(result.error_code).toBe("INVALID_COMMAND");
  });

  it("从 arguments 回退读取命令与超时", async () => {
    const execute = vi.fn(async () => createResult());
    await executeWorkspaceCommand(
      createRequest({
        command: undefined,
        cwd: undefined,
        timeout_ms: undefined,
        arguments: { command: "npm test", cwd: "src", timeout_ms: 1000 },
      }),
      {
        workspaceRoot: "/tmp/workspace",
        sandbox: "seatbelt",
        registry: new CommandRegistry(),
        execute,
      },
    );

    expect(execute).toHaveBeenCalledWith(
      expect.objectContaining({ command: "npm test", cwd: "src", timeoutMs: 1000 }),
    );
  });
});

describe("命令运行注册表", () => {
  it("取消运行会中止正在执行的命令", async () => {
    const registry = new CommandRegistry();
    let received: RunSandboxedCommandOptions | undefined;

    const pending = executeWorkspaceCommand(createRequest({ run_id: "run-42" }), {
      workspaceRoot: "/tmp/workspace",
      sandbox: "seatbelt",
      registry,
      execute: (options) => {
        received = options;
        return new Promise((resolve) => {
          options.signal?.addEventListener("abort", () =>
            resolve(createResult({ exitCode: null, cancelled: true })),
          );
        });
      },
    });

    await vi.waitFor(() => expect(received).toBeDefined());
    expect(registry.activeRunIds).toEqual(["run-42"]);
    expect(registry.cancel("run-42")).toBe(true);

    const result = await pending;

    expect(received?.signal?.aborted).toBe(true);
    expect(result.status).toBe("cancelled");
    expect(registry.activeRunIds).toEqual([]);
  });

  it("取消未知运行返回 false", () => {
    expect(new CommandRegistry().cancel("missing")).toBe(false);
  });
});
