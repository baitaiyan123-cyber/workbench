import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { readArtifactFile, resolveArtifactPath, WorkspaceError } from "../src/main/workspace-operations";

async function tempRoot(): Promise<string> {
  return mkdtemp(join(tmpdir(), "agent-workbench-"));
}

describe("resolveArtifactPath", () => {
  it("download rejects path escape outside workspace root", () => {
    expect(() => resolveArtifactPath("/ws", "../../etc/passwd")).toThrow(WorkspaceError);
    expect(() => resolveArtifactPath("/ws", "docs/../../etc/passwd")).toThrow(WorkspaceError);
    expect(() => resolveArtifactPath("/ws", "/etc/passwd")).toThrow(WorkspaceError);
    expect(resolveArtifactPath("/ws", "docs/a.md")).toBe(join("/ws", "docs/a.md"));
  });
});

describe("readArtifactFile", () => {
  it("download missing file rejects", async () => {
    const root = await tempRoot();
    await expect(readArtifactFile(root, "missing.txt")).rejects.toThrow();
  });

  it("reads file bytes as ArrayBuffer", async () => {
    const root = await tempRoot();
    await writeFile(join(root, "a.txt"), "hello");
    const buffer = await readArtifactFile(root, "a.txt");
    expect(buffer.byteLength).toBe(5);
    expect(new TextDecoder().decode(buffer)).toBe("hello");
  });

  it("download rejects symlink escaping workspace root", async () => {
    const { mkdir, symlink } = await import("node:fs/promises");
    const root = await tempRoot();
    const outside = await tempRoot();
    await writeFile(join(outside, "secret.txt"), "secret");
    await mkdir(join(root, "docs"));
    await symlink(join(outside, "secret.txt"), join(root, "docs", "leak.txt"));
    await expect(readArtifactFile(root, "docs/leak.txt")).rejects.toThrow(WorkspaceError);
  });
});
