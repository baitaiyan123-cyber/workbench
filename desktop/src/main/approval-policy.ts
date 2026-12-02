import type { PermissionMode } from "./permission-store";

const MUTATION_TOOLS = new Set(["workspace.write", "workspace.edit"]);
const EXEC_TOOLS = new Set(["workspace.exec"]);

export function shouldRequireApproval(tool: string, requiresApproval: boolean, mode: PermissionMode): boolean {
  if (EXEC_TOOLS.has(tool) || MUTATION_TOOLS.has(tool)) return mode !== "full";
  return requiresApproval;
}
