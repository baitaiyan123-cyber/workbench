import {
  detectSandboxBackend,
  runSandboxedCommand,
  type CommandResult,
  type RunSandboxedCommandOptions,
  type SandboxBackend,
} from "./command-sandbox";
import type { ToolRequest, ToolResult } from "./server-client";

export type CommandExecutor = (options: RunSandboxedCommandOptions) => Promise<CommandResult>;

export interface CommandExecutionContext {
  workspaceRoot: string;
  sandbox?: SandboxBackend;
  homeDir?: string;
  network?: boolean;
  registry: CommandRegistry;
  execute?: CommandExecutor;
}

export class CommandRegistry {
  private controllers = new Map<string, AbortController>();

  get activeRunIds(): string[] {
    return [...this.controllers.keys()];
  }

  run<T>(runId: string, task: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const controller = new AbortController();
    this.controllers.get(runId)?.abort();
    this.controllers.set(runId, controller);
    return task(controller.signal).finally(() => {
      if (this.controllers.get(runId) === controller) {
        this.controllers.delete(runId);
      }
    });
  }

  cancel(runId: string): boolean {
    const controller = this.controllers.get(runId);
    if (!controller) {
      return false;
    }
    this.controllers.delete(runId);
    controller.abort();
    return true;
  }

  cancelAll(): void {
    for (const controller of this.controllers.values()) {
      controller.abort();
    }
    this.controllers.clear();
  }
}

export async function executeWorkspaceCommand(
  request: ToolRequest,
  context: CommandExecutionContext,
): Promise<ToolResult> {
  const command = readString(request.command) ?? readString(request.arguments?.command);
  if (!command || !command.trim()) {
    return failure(request, "INVALID_COMMAND", "命令不能为空");
  }
  if (command.includes("\x00")) {
    return failure(request, "INVALID_COMMAND", "命令包含非法字符");
  }

  const cwd = readString(request.cwd) ?? readString(request.arguments?.cwd) ?? ".";
  const timeoutMs =
    readNumber(request.timeout_ms) ?? readNumber(request.arguments?.timeout_ms);
  const backend = context.sandbox ?? detectSandboxBackend();
  if (backend === "unavailable") {
    return failure(request, "SANDBOX_UNAVAILABLE", "当前系统没有可用的命令沙箱");
  }

  const executor = context.execute ?? runSandboxedCommand;
  const runId = request.run_id || request.request_id;
  try {
    const result = await context.registry.run(runId, (signal) =>
      executor({
        workspaceRoot: context.workspaceRoot,
        command,
        cwd,
        timeoutMs,
        backend,
        homeDir: context.homeDir,
        network: context.network,
        signal,
      }),
    );
    return toToolResult(request, result, command, cwd);
  } catch (error) {
    const code = (error as { code?: unknown }).code;
    return failure(
      request,
      typeof code === "string" ? code : "COMMAND_FAILED",
      error instanceof Error ? error.message : "命令执行失败",
    );
  }
}

function toToolResult(
  request: ToolRequest,
  result: CommandResult,
  command: string,
  cwd: string,
): ToolResult {
  const data = {
    stdout: result.stdout,
    stderr: result.stderr,
    exit_code: result.exitCode,
    duration_ms: result.durationMs,
    truncated: result.truncated,
    sandbox: result.sandbox,
    command,
    cwd,
  };
  const base = { type: "tool.result" as const, request_id: request.request_id, data };

  if (result.cancelled) {
    return {
      ...base,
      success: false,
      status: "cancelled",
      error_code: "CANCELLED",
      error_message: "命令已取消",
    };
  }
  if (result.timedOut) {
    return {
      ...base,
      success: false,
      status: "failed",
      error_code: "TIMEOUT",
      error_message: "命令执行超时",
    };
  }
  if (result.spawnError) {
    return {
      ...base,
      success: false,
      status: "failed",
      error_code: "SPAWN_FAILED",
      error_message: result.spawnError,
    };
  }
  if (result.exitCode === 0) {
    return { ...base, success: true, status: "succeeded" };
  }
  return {
    ...base,
    success: false,
    status: "failed",
    error_code: "COMMAND_FAILED",
    error_message: `命令退出码 ${result.exitCode ?? "未知"}`,
  };
}

function failure(request: ToolRequest, code: string, message: string): ToolResult {
  return {
    type: "tool.result",
    request_id: request.request_id,
    success: false,
    status: "failed",
    error_code: code,
    error_message: message,
  };
}

function readString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function readNumber(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }
  return undefined;
}
