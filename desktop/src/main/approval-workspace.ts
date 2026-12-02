import type { WorkspaceRecord } from "./workspace-store";

type WorkspaceLookup = {
  getWorkspace: (workspaceId: string) => Promise<WorkspaceRecord | null>;
};

export async function resolveApprovalWorkspace(
  store: WorkspaceLookup,
  workspaceId: string,
): Promise<WorkspaceRecord> {
  const workspace = await store.getWorkspace(workspaceId);
  if (!workspace) throw new Error("工作区不存在");
  return workspace;
}
