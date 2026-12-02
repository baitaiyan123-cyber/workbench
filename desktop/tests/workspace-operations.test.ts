import { mkdtemp, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { applyTextPatch, readTextFile, resolveWorkspacePath } from "../src/main/workspace-operations";

async function tempRoot(): Promise<string> {
  return mkdtemp(join(tmpdir(), "agent-workbench-"));
}

describe("本地工作区安全", () => {
  it("拒绝跳出工作区的相对路径", async () => {
    const root = await tempRoot();

    await expect(resolveWorkspacePath(root, "../secret.txt")).rejects.toThrow("工作区");
  });

  it("拒绝通过符号链接跳出工作区", async () => {
    const root = await tempRoot();
    const outside = await tempRoot();
    await writeFile(join(outside, "secret.txt"), "secret", "utf8");
    await symlink(outside, join(root, "linked"), "dir");

    await expect(resolveWorkspacePath(root, "linked/secret.txt")).rejects.toThrow("工作区");
  });

  it("写入前校验 expected_hash", async () => {
    const root = await tempRoot();
    await writeFile(join(root, "main.py"), "print('old')", "utf8");

    await expect(
      applyTextPatch(root, "main.py", "bad-hash", "print('new')"),
    ).rejects.toMatchObject({ code: "FILE_CONFLICT" });
  });

  it("成功修改文件并返回 hash 和 diff", async () => {
    const root = await tempRoot();
    await writeFile(join(root, "main.py"), "print('old')", "utf8");
    const original = await readTextFile(root, "main.py", 1024);

    const result = await applyTextPatch(root, "main.py", original.sha256, "print('new')");

    expect(result.operation).toBe("modify");
    expect(result.beforeHash).toBe(original.sha256);
    expect(result.diff).toContain("-print('old')");
    expect((await readTextFile(root, "main.py", 1024)).content).toBe("print('new')");
  });
});

