import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { WorkspaceStore } from "../src/main/workspace-store";

describe("工作区本地存储", () => {
  it("保存和读取工作区授权信息", async () => {
    const root = await mkdtemp(join(tmpdir(), "agent-workspace-store-"));
    const store = new WorkspaceStore(join(root, "workspace.json"));
    const record = {
      workspaceId: "workspace-1",
      displayName: "项目",
      root: root,
      rootFingerprint: "sha256:abcdef12",
    };

    await store.set(record);

    expect(await store.get()).toEqual(record);
  });

  it("可以保存和清除 session token", async () => {
    const root = await mkdtemp(join(tmpdir(), "agent-credentials-store-"));
    const store = new WorkspaceStore(join(root, "workspace.json"));

    await store.setCredentials({ sessionToken: "session-token" });

    expect(await store.getCredentials()).toEqual({ sessionToken: "session-token" });
    await store.clearCredentials();
    expect(await store.getCredentials()).toBeNull();
  });

  it("新登录凭据会覆盖旧 session token", async () => {
    const root = await mkdtemp(join(tmpdir(), "agent-credentials-replace-"));
    const store = new WorkspaceStore(join(root, "workspace.json"));

    await store.setCredentials({ sessionToken: "old-session-token" });
    await store.setCredentials({ sessionToken: "new-session-token" });

    await expect(store.getCredentials()).resolves.toEqual({ sessionToken: "new-session-token" });
  });

  it("按 workspace ID 保存多个本地目录", async () => {
    const root = await mkdtemp(join(tmpdir(), "agent-workspace-history-"));
    const store = new WorkspaceStore(join(root, "workspace.json"));
    const first = { workspaceId: "workspace-1", displayName: "项目一", root, rootFingerprint: "sha256:first" };
    const second = { workspaceId: "workspace-2", displayName: "项目二", root: join(root, "two"), rootFingerprint: "sha256:second" };

    await store.saveWorkspace(first);
    await store.saveWorkspace(second);

    await expect(store.getWorkspace("workspace-1")).resolves.toEqual(first);
    await expect(store.getWorkspace("workspace-2")).resolves.toEqual(second);
    await expect(store.getWorkspace("missing")).resolves.toBeNull();
  });
});

