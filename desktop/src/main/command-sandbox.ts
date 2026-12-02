import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { isAbsolute, join, relative, resolve, sep } from "node:path";

export type SandboxBackend = "seatbelt" | "bubblewrap" | "unavailable";

export const OUTPUT_LIMIT_BYTES = 256 * 1024;
const DEFAULT_TIMEOUT_MS = 30_000;
const MIN_TIMEOUT_MS = 1_000;
const MAX_TIMEOUT_MS = 300_000;
const SANDBOX_EXEC = "/usr/bin/sandbox-exec";
const BWRAP_CANDIDATES = ["/usr/bin/bwrap", "/usr/local/bin/bwrap", "/bin/bwrap"];
const SAFE_PATH = "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin";
const SENSITIVE_HOME_DIRS = [
  ".ssh",
  ".aws",
  ".gnupg",
  ".config/gh",
  ".docker",
  "Library/Keychains",
];
const SEATBELT_SYSTEM_READS = [
  "/System",
  "/usr",
  "/usr/bin",
  "/bin",
  "/sbin",
  "/Library",
  "/opt/homebrew",
  "/usr/local",
  "/etc",
  "/private/etc",
  "/private/var/db",
  "/private/var/folders",
  "/dev",
];
const SEATBELT_CONFIG_READS = [
  ".gitconfig",
  ".config/git",
  ".npmrc",
  ".yarnrc",
  ".config/pip",
];

export interface SandboxProfileOptions {
  workspaceRoot: string;
  tempDir: string;
  homeDir: string;
  network?: boolean;
}

export interface BwrapArgsOptions {
  workspaceRoot: string;
  homeDir: string;
  tempDir: string;
  cwd: string;
  network?: boolean;
}

export interface PrepareSandboxOptions {
  backend: SandboxBackend;
  workspaceRoot: string;
  command: string;
  cwd?: string;
  homeDir?: string;
  tempDir?: string;
  network?: boolean;
}

export interface SandboxExecution {
  file: string;
  args: string[];
  cleanup(): Promise<void>;
}

export interface ProcessResult {
  stdout: string;
  stderr: string;
  exitCode: number | null;
  durationMs: number;
  truncated: boolean;
  timedOut: boolean;
  cancelled: boolean;
  spawnError?: string;
}

export interface ProcessOptions {
  timeoutMs?: number;
  signal?: AbortSignal;
  env?: NodeJS.ProcessEnv;
  cwd?: string;
  maxOutputBytes?: number;
}

export interface RunSandboxedCommandOptions {
  workspaceRoot: string;
  command: string;
  backend?: SandboxBackend;
  cwd?: string;
  timeoutMs?: number;
  homeDir?: string;
  network?: boolean;
  signal?: AbortSignal;
  maxOutputBytes?: number;
}

export type CommandErrorCode =
  | "TIMEOUT"
  | "CANCELLED"
  | "SPAWN_FAILED"
  | "SANDBOX_UNAVAILABLE"
  | "INVALID_CWD"
  | "INVALID_COMMAND";

export interface CommandResult extends ProcessResult {
  sandbox: SandboxBackend;
  errorCode?: CommandErrorCode;
}

export function detectSandboxBackend(
  platform: NodeJS.Platform = process.platform,
  exists: (path: string) => boolean = existsSync,
): SandboxBackend {
  if (platform === "darwin") {
    return exists(SANDBOX_EXEC) ? "seatbelt" : "unavailable";
  }
  if (platform === "linux") {
    return BWRAP_CANDIDATES.some((candidate) => exists(candidate)) ? "bubblewrap" : "unavailable";
  }
  return "unavailable";
}

export function buildSeatbeltProfile(options: SandboxProfileOptions): string {
  const configPaths = SEATBELT_CONFIG_READS.map((path) => join(options.homeDir, path));
  const writePaths = [options.workspaceRoot, options.tempDir];
  const deniedPaths = SENSITIVE_HOME_DIRS.map((path) => join(options.homeDir, path));
  const lines = [
    "(version 1)",
    "(deny default)",
    "(allow process-exec)",
    "(allow process-fork)",
    "(allow signal (target same-sandbox))",
    "(allow sysctl-read)",
    "(allow mach-lookup)",
    "(allow file-map-executable)",
    '(allow file-read* (subpath "/"))',
    `(allow file-read* ${formatSubpaths(SEATBELT_SYSTEM_READS)})`,
    `(allow file-write* ${formatSubpaths(writePaths)})`,
    '(allow file-write* (literal "/dev/null") (literal "/dev/stdout") (literal "/dev/stderr"))',
    // 只拒绝 HOME 的内容读取，保留元数据访问，否则工作区位于 HOME 下时 getcwd/stat 失败。
    `(deny file-read-data (subpath ${quote(options.homeDir)}))`,
    ...formatAncestorAllows(options.homeDir, options.workspaceRoot),
    `(allow file-read* ${formatSubpaths([options.workspaceRoot, options.tempDir, ...configPaths])})`,
    // file-read-data 通配规则不会覆盖上面的显式 deny，需要再显式放行内容读取。
    `(allow file-read-data ${formatSubpaths([options.workspaceRoot, options.tempDir, ...configPaths])})`,
    ...deniedPaths.map((path) => `(deny file-read* (subpath ${quote(path)}))`),
    options.network === false ? "(deny network*)" : "(allow network*)",
  ];
  return `${lines.join("\n")}\n`;
}

export function buildBwrapArgs(options: BwrapArgsOptions): string[] {
  const args = [
    "--die-with-parent",
    "--unshare-pid",
    "--unshare-ipc",
    "--unshare-uts",
    "--unshare-cgroup",
    "--ro-bind",
    "/",
    "/",
    "--bind",
    options.workspaceRoot,
    options.workspaceRoot,
    "--tmpfs",
    options.tempDir,
    "--tmpfs",
    "/tmp",
  ];
  for (const sensitive of SENSITIVE_HOME_DIRS) {
    args.push("--tmpfs", join(options.homeDir, sensitive));
  }
  if (options.network === false) {
    args.push("--unshare-net");
  }
  args.push("--chdir", options.cwd);
  return args;
}

export function sanitizeCommandEnv(workspaceRoot: string, tempDir: string): NodeJS.ProcessEnv {
  const cacheRoot = join(workspaceRoot, ".agent-workbench", "cache");
  return {
    PATH: SAFE_PATH,
    HOME: process.env.HOME || homedir(),
    LANG: process.env.LANG || "en_US.UTF-8",
    TMPDIR: tempDir,
    TMP: tempDir,
    TEMP: tempDir,
    XDG_CACHE_HOME: cacheRoot,
    npm_config_cache: join(cacheRoot, "npm"),
    PIP_CACHE_DIR: join(cacheRoot, "pip"),
    TERM: "dumb",
    NO_COLOR: "1",
  };
}

export function truncateOutput(
  value: string,
  limit: number = OUTPUT_LIMIT_BYTES,
): { text: string; truncated: boolean } {
  if (value.length <= limit) {
    return { text: value, truncated: false };
  }
  const suffix = "\n…（输出已截断）";
  if (limit <= suffix.length) {
    return { text: value.slice(0, limit), truncated: true };
  }
  return {
    text: `${value.slice(0, limit - suffix.length)}${suffix}`,
    truncated: true,
  };
}

export async function prepareSandboxExecution(
  options: PrepareSandboxOptions,
): Promise<SandboxExecution> {
  if (options.backend === "unavailable") {
    throw commandError("SANDBOX_UNAVAILABLE", "当前系统没有可用的命令沙箱");
  }
  const homeDir = canonicalPath(options.homeDir || process.env.HOME || homedir());
  const workspaceRoot = canonicalPath(resolve(options.workspaceRoot));
  const cwd = options.cwd ? resolve(options.cwd) : workspaceRoot;
  const tempDir = canonicalPath(join(workspaceRoot, ".agent-workbench", "tmp"));

  if (options.backend === "bubblewrap") {
    const executable = BWRAP_CANDIDATES.find((candidate) => existsSync(candidate)) || "bwrap";
    return {
      file: executable,
      args: [
        ...buildBwrapArgs({
          workspaceRoot,
          homeDir,
          tempDir,
          cwd,
          network: options.network,
        }),
        "--",
        "/bin/sh",
        "-c",
        options.command,
      ],
      cleanup: async () => {},
    };
  }

  const profileDir = await mkdtemp(join(tmpdir(), "agent-workbench-seatbelt-"));
  const profilePath = join(profileDir, "profile.sb");
  await writeFile(
    profilePath,
    buildSeatbeltProfile({ workspaceRoot, tempDir, homeDir, network: options.network }),
    { encoding: "utf8", mode: 0o600 },
  );
  return {
    file: SANDBOX_EXEC,
    args: ["-f", profilePath, "/bin/sh", "-c", options.command],
    cleanup: () => rm(profileDir, { recursive: true, force: true }),
  };
}

export async function runProcess(
  file: string,
  args: string[],
  options: ProcessOptions = {},
): Promise<ProcessResult> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxOutputBytes = options.maxOutputBytes ?? OUTPUT_LIMIT_BYTES;
  const startedAt = Date.now();
  const signal = options.signal;

  return new Promise<ProcessResult>((resolvePromise) => {
    let stdout = "";
    let stderr = "";
    let totalBytes = 0;
    let truncated = false;
    let timedOut = false;
    let cancelled = false;
    let settled = false;
    let timer: NodeJS.Timeout | undefined;

    const child = spawn(file, args, {
      cwd: options.cwd,
      env: options.env,
      detached: process.platform !== "win32",
      stdio: ["ignore", "pipe", "pipe"],
    });

    const finish = (exitCode: number | null, spawnError?: string) => {
      if (settled) {
        return;
      }
      settled = true;
      if (timer) {
        clearTimeout(timer);
      }
      signal?.removeEventListener("abort", onAbort);
      resolvePromise({
        stdout,
        stderr,
        exitCode,
        durationMs: Date.now() - startedAt,
        truncated,
        timedOut,
        cancelled,
        ...(spawnError ? { spawnError } : {}),
      });
    };

    const append = (chunk: Buffer) => {
      if (truncated) {
        return;
      }
      const remaining = maxOutputBytes - totalBytes;
      if (remaining <= 0) {
        truncated = true;
        return;
      }
      const slice = chunk.length > remaining ? chunk.subarray(0, remaining) : chunk;
      const text = slice.toString("utf8");
      totalBytes += slice.length;
      if (chunk.length > remaining) {
        truncated = true;
      }
      return text;
    };

    child.stdout?.on("data", (chunk: Buffer) => {
      const text = append(chunk);
      if (text) {
        stdout += text;
      }
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      const text = append(chunk);
      if (text) {
        stderr += text;
      }
    });

    child.on("error", (error: Error) => {
      finish(null, error.message);
    });
    child.on("close", (code: number | null) => {
      finish(code);
    });

    const onAbort = () => {
      cancelled = true;
      killProcessGroup(child);
    };

    if (signal) {
      if (signal.aborted) {
        onAbort();
      } else {
        signal.addEventListener("abort", onAbort, { once: true });
      }
    }

    timer = setTimeout(() => {
      timedOut = true;
      killProcessGroup(child);
    }, timeoutMs);
  });
}

export async function runSandboxedCommand(
  options: RunSandboxedCommandOptions,
): Promise<CommandResult> {
  if (typeof options.command !== "string" || !options.command.trim()) {
    throw commandError("INVALID_COMMAND", "命令不能为空");
  }
  if (options.command.includes("\x00")) {
    throw commandError("INVALID_COMMAND", "命令包含非法字符");
  }

  const workspaceRoot = resolve(options.workspaceRoot);
  const cwd = resolveWorkspaceCwd(workspaceRoot, options.cwd ?? ".");
  const backend = options.backend ?? detectSandboxBackend();
  if (backend === "unavailable") {
    throw commandError("SANDBOX_UNAVAILABLE", "当前系统没有可用的命令沙箱");
  }

  const tempDir = join(workspaceRoot, ".agent-workbench", "tmp");
  await mkdir(tempDir, { recursive: true });
  const timeoutMs = clampTimeout(options.timeoutMs);
  const execution = await prepareSandboxExecution({
    backend,
    workspaceRoot,
    command: options.command,
    cwd,
    homeDir: options.homeDir,
    tempDir,
    network: options.network,
  });

  try {
    const result = await runProcess(execution.file, execution.args, {
      timeoutMs,
      signal: options.signal,
      env: sanitizeCommandEnv(workspaceRoot, tempDir),
      cwd,
      maxOutputBytes: options.maxOutputBytes,
    });
    const errorCode = result.timedOut
      ? "TIMEOUT"
      : result.cancelled
        ? "CANCELLED"
        : result.spawnError
          ? "SPAWN_FAILED"
          : undefined;
    return { ...result, sandbox: backend, ...(errorCode ? { errorCode } : {}) };
  } finally {
    await execution.cleanup();
  }
}

function resolveWorkspaceCwd(workspaceRoot: string, cwd: string): string {
  if (typeof cwd !== "string" || cwd.includes("\x00")) {
    throw commandError("INVALID_CWD", "非法工作区路径");
  }
  const target = resolve(workspaceRoot, cwd);
  const relativePath = relative(workspaceRoot, target);
  if (
    relativePath === ".." ||
    relativePath.startsWith(`..${sep}`) ||
    isAbsolute(relativePath)
  ) {
    throw commandError("INVALID_CWD", "cwd 必须位于工作区内部");
  }
  return target;
}

function clampTimeout(timeoutMs: number | undefined): number {
  if (typeof timeoutMs !== "number" || !Number.isFinite(timeoutMs)) {
    return DEFAULT_TIMEOUT_MS;
  }
  return Math.max(MIN_TIMEOUT_MS, Math.min(MAX_TIMEOUT_MS, Math.trunc(timeoutMs)));
}

function killProcessGroup(child: ChildProcess): void {
  if (child.pid == null) {
    return;
  }
  try {
    process.kill(-child.pid, "SIGKILL");
  } catch {
    try {
      child.kill("SIGKILL");
    } catch {
      // Process already exited.
    }
  }
}

function canonicalPath(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}

function formatSubpaths(paths: string[]): string {
  return paths.map((path) => `(subpath ${quote(path)})`).join(" ");
}

function formatAncestorAllows(homeDir: string, workspaceRoot: string): string[] {
  const ancestors = pathAncestorsWithin(homeDir, workspaceRoot);
  if (ancestors.length === 0) {
    return [];
  }
  const literals = ancestors.map((path) => `(literal ${quote(path)})`).join(" ");
  return [
    `(allow file-read* ${literals})`,
    `(allow file-read-data ${literals})`,
  ];
}

function pathAncestorsWithin(parent: string, child: string): string[] {
  const parentPath = resolve(parent);
  const childPath = resolve(child);
  const relativePath = relative(parentPath, childPath);
  if (relativePath === "") {
    return [parentPath];
  }
  if (
    relativePath === ".." ||
    relativePath.startsWith(`..${sep}`) ||
    isAbsolute(relativePath)
  ) {
    return [];
  }
  const ancestors = [parentPath];
  let current = parentPath;
  for (const segment of relativePath.split(sep)) {
    current = join(current, segment);
    ancestors.push(current);
  }
  return ancestors;
}

function quote(value: string): string {
  return `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

function commandError(code: CommandErrorCode, message: string): Error & { code: CommandErrorCode } {
  return Object.assign(new Error(message), { code });
}
