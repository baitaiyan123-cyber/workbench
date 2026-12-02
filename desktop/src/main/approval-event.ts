import type { SandboxBackend } from "./command-sandbox";
import { normalizeToolName, type ToolRequest } from "./server-client";

export type ApprovalEvent = {
  type: "tool.approval_required";
  request_id: string;
  path: string;
  operation: string;
  patch: string;
  command: string;
  cwd: string;
  timeout_ms: number | null;
  sandbox: SandboxBackend;
};

function stringArgument(request: ToolRequest, key: string): string {
  const value = request.arguments?.[key];
  return typeof value === "string" ? value : "";
}

function numberArgument(request: ToolRequest, key: string): number | null {
  const value = request.arguments?.[key];
  return typeof value === "number" ? value : null;
}

export function buildApprovalEvent(
  request: ToolRequest,
  sandbox: SandboxBackend,
): ApprovalEvent {
  const command = request.command ?? stringArgument(request, "command");
  const cwd = request.cwd ?? stringArgument(request, "cwd");
  const timeoutMs = request.timeout_ms ?? numberArgument(request, "timeout_ms");
  return {
    type: "tool.approval_required",
    request_id: request.request_id,
    path: request.path,
    operation: normalizeToolName(request.tool),
    patch: request.patch ?? stringArgument(request, "content"),
    command,
    cwd: cwd || ".",
    timeout_ms: timeoutMs,
    sandbox,
  };
}
