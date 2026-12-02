import { createHash } from "node:crypto";
import { access, lstat, mkdir, open, readFile, realpath, rename, stat, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, normalize, relative, resolve, sep } from "node:path";

export type WorkspaceEntry = {
  name: string;
  relativePath: string;
  kind: "file" | "directory" | "symlink";
  size: number;
};

export type WorkspaceReadResult = {
  path: string;
  content: string;
  size: number;
  sha256: string;
  truncated: boolean;
};

export type WorkspaceChangeResult = {
  path: string;
  operation: "create" | "modify";
  beforeHash: string | null;
  afterHash: string;
  diff: string;
  size: number;
};

export class WorkspaceError extends Error {
  constructor(public readonly code: string, message: string) {
    super(message);
    this.name = "WorkspaceError";
  }
}

function assertRelativePath(relativePath: string): void {
  if (relativePath.includes("\0") || isAbsolute(relativePath)) {
    throw new WorkspaceError("INVALID_PATH", "路径必须是工作区内的相对路径");
  }
  const normalized = normalize(relativePath || ".");
  if (normalized === ".." || normalized.startsWith(`..${sep}`)) {
    throw new WorkspaceError("OUTSIDE_WORKSPACE", "路径不能跳出工作区");
  }
}

async function resolveExistingOrParent(root: string, target: string): Promise<string> {
  try {
    return await realpath(target);
  } catch {
    const parent = await realpath(dirname(target));
    return join(parent, target.slice(dirname(target).length + 1));
  }
}

export async function resolveWorkspacePath(root: string, relativePath: string): Promise<string> {
  assertRelativePath(relativePath);
  const realRoot = await realpath(root);
  const target = resolve(realRoot, relativePath || ".");
  const candidate = await resolveExistingOrParent(realRoot, target);
  const outside = relative(realRoot, candidate);
  if (outside === ".." || outside.startsWith(`..${sep}`) || isAbsolute(outside)) {
    throw new WorkspaceError("OUTSIDE_WORKSPACE", "路径不能跳出工作区");
  }
  return candidate;
}

export function resolveArtifactPath(root: string, artifactId: string): string {
  assertRelativePath(artifactId);
  return resolve(root, artifactId || ".");
}

export async function readArtifactFile(root: string, artifactId: string): Promise<ArrayBuffer> {
  const target = resolveArtifactPath(root, artifactId);
  const realRoot = await realpath(root);
  const realTarget = await realpath(target);
  const outside = relative(realRoot, realTarget);
  if (outside === ".." || outside.startsWith(`..${sep}`) || isAbsolute(outside)) {
    throw new WorkspaceError("OUTSIDE_WORKSPACE", "路径不能跳出工作区");
  }
  const data = await readFile(realTarget);
  // Node Buffers are always backed by ArrayBuffer; TS widens the type via ArrayBufferLike.
  return data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer;
}

function sha256(content: Buffer | string): string {
  return createHash("sha256").update(content).digest("hex");
}

function simpleUnifiedDiff(path: string, before: string, after: string): string {
  const oldLines = before.split("\n").map((line) => `-${line}`);
  const newLines = after.split("\n").map((line) => `+${line}`);
  return [`--- a/${path}`, `+++ b/${path}`, ...oldLines, ...newLines].join("\n");
}

export async function listDirectory(root: string, relativePath = "."): Promise<WorkspaceEntry[]> {
  const directory = await resolveWorkspacePath(root, relativePath);
  const entries = await (await import("node:fs/promises")).readdir(directory, { withFileTypes: true });
  const result: WorkspaceEntry[] = [];
  for (const entry of entries) {
    const entryPath = join(directory, entry.name);
    const info = await lstat(entryPath);
    const kind = entry.isDirectory() ? "directory" : entry.isSymbolicLink() ? "symlink" : "file";
    result.push({
      name: entry.name,
      relativePath: relative(await realpath(root), entryPath),
      kind,
      size: info.isFile() ? info.size : 0,
    });
  }
  return result.sort((a, b) => a.relativePath.localeCompare(b.relativePath));
}

export async function readTextFile(root: string, relativePath: string, maxBytes: number): Promise<WorkspaceReadResult> {
  const filePath = await resolveWorkspacePath(root, relativePath);
  const info = await stat(filePath);
  if (!info.isFile()) throw new WorkspaceError("NOT_FILE", "目标不是可读取资源");
  const handle = await open(filePath, "r");
  const digest = createHash("sha256");
  const captured: Buffer[] = [];
  let capturedBytes = 0;
  let position = 0;
  try {
    const chunk = Buffer.alloc(64 * 1024);
    while (true) {
      const { bytesRead } = await handle.read(chunk, 0, chunk.byteLength, position);
      if (bytesRead === 0) break;
      const current = chunk.subarray(0, bytesRead);
      digest.update(current);
      if (capturedBytes < maxBytes) {
        const remaining = maxBytes + 1 - capturedBytes;
        captured.push(current.subarray(0, remaining));
        capturedBytes += Math.min(current.byteLength, remaining);
      }
      position += bytesRead;
    }
  } finally {
    await handle.close();
  }
  const bytes = Buffer.concat(captured);
  const truncated = info.size > maxBytes;
  const contentBytes = truncated ? bytes.subarray(0, maxBytes) : bytes;
  return {
    path: relativePath,
    content: contentBytes.toString("utf8"),
    size: info.size,
    sha256: digest.digest("hex"),
    truncated,
  };
}

export async function applyTextPatch(
  root: string,
  relativePath: string,
  expectedHash: string,
  content: string,
  maxBytes = 2 * 1024 * 1024,
): Promise<WorkspaceChangeResult> {
  const filePath = await resolveWorkspacePath(root, relativePath);
  const exists = await access(filePath).then(() => true).catch(() => false);
  const before = exists ? await readFile(filePath) : Buffer.alloc(0);
  if (Buffer.byteLength(content, "utf8") > maxBytes) throw new WorkspaceError("FILE_TOO_LARGE", "写入内容超过大小限制");
  const beforeHash = exists ? sha256(before) : null;
  if (beforeHash !== expectedHash && !(beforeHash === null && expectedHash === "")) {
    throw new WorkspaceError("FILE_CONFLICT", "工作区资源已被外部修改");
  }
  const next = Buffer.from(content, "utf8");
  const temporary = `${filePath}.agent-workbench-${process.pid}-${Date.now()}.tmp`;
  await mkdir(dirname(filePath), { recursive: true });
  await writeFile(temporary, next, { mode: 0o600 });
  await rename(temporary, filePath);
  return {
    path: relativePath,
    operation: exists ? "modify" : "create",
    beforeHash,
    afterHash: sha256(next),
    diff: simpleUnifiedDiff(relativePath, before.toString("utf8"), content),
    size: next.byteLength,
  };
}

