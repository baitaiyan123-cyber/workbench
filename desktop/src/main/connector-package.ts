import { mkdir, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { strFromU8, unzipSync } from "fflate";
import type { ConnectorEnvField } from "./connector-types";

export type PackageCandidate = {
  transport: "stdio" | "streamable-http";
  command: string;
  args: string[];
  cwd: string;
  portEnv?: string;
  path?: string;
  confidence: "high" | "medium" | "low";
  reason: string;
};

export type PackageEnvField = ConnectorEnvField;

const PYTHON_COMMAND = process.platform === "win32" ? "python" : "python3";

export type PackageAnalysis = {
  runtime: "node" | "python" | "unknown";
  candidates: PackageCandidate[];
  env: PackageEnvField[];
  install: { command: string; args: string[] } | null;
  build: { command: string; args: string[] } | null;
};

const MAX_TOTAL_BYTES = 200 * 1024 * 1024;
const GENERATED_DIRECTORY_NAMES = new Set([
  ".git",
  ".venv",
  "venv",
  "node_modules",
  "__pycache__",
  ".pytest_cache",
  ".mypy_cache",
  ".ruff_cache",
  ".tox",
  ".env",
]);

function normalizeEntryPath(raw: string): string | null {
  if (raw.startsWith("__MACOSX/") || raw.endsWith("/") || raw === ".DS_Store") return null;
  const value = raw.replace(/\\/g, "/");
  if (value.startsWith("/") || /^[a-zA-Z]:\//.test(value)) throw new Error("连接器包包含非法路径");
  const segments = value.split("/");
  if (segments.some((segment) => segment === ".." || segment === "")) throw new Error("连接器包包含非法路径");
  if (segments.at(-1) === ".DS_Store") return null;
  return segments.join("/");
}

function isGeneratedPath(path: string): boolean {
  return path.split("/").some((segment) => GENERATED_DIRECTORY_NAMES.has(segment));
}

function readEntries(bytes: Uint8Array): Map<string, Uint8Array> {
  if (bytes.length < 2 || bytes[0] !== 0x50 || bytes[1] !== 0x4b) throw new Error("连接器包不是有效的 zip 文件");
  let files: Record<string, Uint8Array>;
  try {
    files = unzipSync(bytes);
  } catch {
    throw new Error("连接器包解压失败");
  }
  const entries = Object.entries(files);
  let total = 0;
  const result = new Map<string, Uint8Array>();
  for (const [raw, data] of entries) {
    const path = normalizeEntryPath(raw);
    if (!path || isGeneratedPath(path)) continue;
    total += data.byteLength;
    if (total > MAX_TOTAL_BYTES) throw new Error(`连接器包体积过大（最多 ${MAX_TOTAL_BYTES / 1024 / 1024}MB）`);
    result.set(path, data);
  }
  return collapseWrapperDirectory(result);
}

function collapseWrapperDirectory(entries: Map<string, Uint8Array>): Map<string, Uint8Array> {
  const paths = [...entries.keys()];
  if (paths.length === 0) return entries;
  const first = paths[0].split("/")[0];
  if (!first || paths.some((path) => !path.startsWith(`${first}/`))) return entries;
  return new Map(paths.map((path) => [path.slice(first.length + 1), entries.get(path) as Uint8Array]));
}

export async function extractConnectorZip(bytes: Uint8Array, destination: string): Promise<void> {
  const entries = readEntries(bytes);
  await mkdir(destination, { recursive: true, mode: 0o700 });
  for (const [path, data] of entries) {
    const target = join(destination, path);
    await mkdir(dirname(target), { recursive: true, mode: 0o700 });
    await writeFile(target, data, { mode: 0o600 });
  }
}

export async function installConnectorPackage(bytes: Uint8Array, id: string, userDataRoot: string): Promise<string> {
  if (!/^[a-f0-9-]{8,100}$/i.test(id)) throw new Error("连接器 ID 无效");
  const destination = join(userDataRoot, "connectors", id, "package");
  await rm(destination, { recursive: true, force: true });
  await extractConnectorZip(bytes, destination);
  return destination;
}

function text(entries: Map<string, Uint8Array>, path: string): string | null {
  const data = entries.get(path);
  return data ? strFromU8(data) : null;
}

function json(entries: Map<string, Uint8Array>, path: string): Record<string, any> | null {
  const source = text(entries, path);
  if (!source) return null;
  try {
    const value = JSON.parse(source) as unknown;
    return typeof value === "object" && value !== null ? value as Record<string, any> : null;
  } catch {
    return null;
  }
}

function quoteValue(value: string): string {
  const trimmed = value.trim();
  if ((trimmed.startsWith('"') && trimmed.endsWith('"')) || (trimmed.startsWith("'") && trimmed.endsWith("'"))) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function parseEnv(entries: Map<string, Uint8Array>): PackageAnalysis["env"] {
  const source = text(entries, ".env.example") ?? text(entries, ".env.sample") ?? "";
  const values: PackageAnalysis["env"] = [];
  const known = new Set<string>();
  let comments: string[] = [];

  const addValue = (name: string, raw: string, description: string | undefined, commented: boolean) => {
    if (known.has(name)) return;
    known.add(name);
    const secret = /token|key|password|secret|cookie|authorization/i.test(name);
    const placeholder = /(?:your|example|replace[-_ ]?me|<[^>]+>)/i.test(raw);
    values.push({
      name,
      required: commented ? false : raw.length === 0 || placeholder,
      secret,
      ...(raw.length > 0 && !secret && !placeholder ? { defaultValue: raw } : {}),
      ...(description ? { description } : {}),
      source: "env-example",
    });
  };

  for (const line of source.split(/\r?\n/)) {
    const commentedMatch = /^\s*#\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line);
    const activeMatch = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line);
    if (commentedMatch) {
      addValue(commentedMatch[1], quoteValue(commentedMatch[2]), comments.join(" ").trim() || undefined, true);
      comments = [];
      continue;
    }
    if (activeMatch) {
      addValue(activeMatch[1], quoteValue(activeMatch[2]), comments.join(" ").trim() || undefined, false);
      comments = [];
      continue;
    }
    const comment = /^\s*#\s*(.*?)\s*$/.exec(line)?.[1]?.trim();
    comments = comment ? [...comments, comment] : [];
  }
  return values;
}

function inferTransportEnv(entries: Map<string, Uint8Array>): PackageAnalysis["env"] {
  const supportsStdio = [...entries.values()].some((data) => /mcp\.run\s*\(\s*transport\s*=\s*["']stdio["']/s.test(strFromU8(data)));
  const supportsHttp = [...entries.values()].some((data) => /mcp\.run\s*\(\s*transport\s*=\s*["']http["']/s.test(strFromU8(data)));
  const readsTransport = [...entries.values()].some((data) => /(?:os\.getenv|process\.env)\s*\(?.*MCP_TRANSPORT/s.test(strFromU8(data)));
  if (!supportsStdio || !supportsHttp || !readsTransport) return [];
  return [{
    name: "MCP_TRANSPORT",
    required: false,
    secret: false,
    defaultValue: "http",
    description: "MCP 传输方式。选择 stdio 时由连接器自动设置。",
    source: "inferred",
  }];
}

function scriptCandidate(script: string, reason: string, confidence: PackageCandidate["confidence"] = "high"): PackageCandidate {
  const parts = script.trim().split(/\s+/);
  return { transport: "stdio", command: parts[0] ?? "", args: parts.slice(1), cwd: ".", confidence, reason };
}

export function normalizePackageCandidate(candidate: PackageCandidate): PackageCandidate {
  if (!candidate || (candidate.transport !== "stdio" && candidate.transport !== "streamable-http")) throw new Error("连接器传输方式无效");
  const command = candidate.command.trim();
  if (!command) throw new Error("连接器启动命令不能为空");
  const cwd = candidate.cwd.trim() || ".";
  if (cwd.startsWith("/") || /^[a-zA-Z]:[\\/]/.test(cwd) || cwd.split(/[\\/]/).some((segment) => segment === "..")) throw new Error("连接器工作目录必须位于代码包内");
  const args = Array.isArray(candidate.args) && candidate.args.every((arg) => typeof arg === "string") ? candidate.args : null;
  if (!args) throw new Error("连接器启动参数无效");
  const portEnv = candidate.portEnv?.trim();
  if (candidate.transport === "streamable-http" && (!portEnv || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(portEnv))) throw new Error("本地 HTTP 连接器缺少合法端口变量名");
  const path = candidate.path?.trim();
  if (candidate.transport === "streamable-http" && path && !path.startsWith("/")) throw new Error("MCP 路径必须以 / 开头");
  return {
    ...candidate,
    command,
    args: args.map((arg) => arg.trim()),
    cwd,
    ...(portEnv ? { portEnv } : {}),
    ...(path ? { path } : {}),
  };
}

function addCandidate(candidates: PackageCandidate[], candidate: PackageCandidate): void {
  const key = JSON.stringify([candidate.transport, candidate.command, candidate.args, candidate.portEnv, candidate.path]);
  if (!candidates.some((item) => JSON.stringify([item.transport, item.command, item.args, item.portEnv, item.path]) === key)) {
    candidates.push(candidate);
  }
}

function inferMcpConfig(entries: Map<string, Uint8Array>, candidates: PackageCandidate[]): void {
  const config = json(entries, "mcp.json");
  if (!config) return;
  const source = config.mcpServers && typeof config.mcpServers === "object" ? config.mcpServers : config.servers;
  const configs = source && typeof source === "object" ? Object.values(source) : [config];
  for (const value of configs) {
    if (!value || typeof value !== "object") continue;
    const item = value as Record<string, any>;
    const command = typeof item.command === "string" ? item.command : "";
    const args = Array.isArray(item.args) ? item.args.filter((arg): arg is string => typeof arg === "string") : [];
    if (command) {
      addCandidate(candidates, {
        transport: "stdio",
        command,
        args,
        cwd: typeof item.cwd === "string" ? item.cwd : ".",
        confidence: "high",
        reason: "mcp.json 声明了 stdio 启动命令",
      });
    }
    if (typeof item.url === "string") {
      addCandidate(candidates, {
        transport: "streamable-http",
        command,
        args,
        cwd: typeof item.cwd === "string" ? item.cwd : ".",
        path: typeof item.path === "string" ? item.path : undefined,
        confidence: "high",
        reason: "mcp.json 声明了 HTTP 地址",
      });
    }
  }
}

function connectorDescriptor(entries: Map<string, Uint8Array>): Record<string, any> | null {
  return json(entries, "connector.json");
}

function inferConnectorDescriptor(config: Record<string, any> | null, candidates: PackageCandidate[]): void {
  if (!config || typeof config.start !== "object" || config.start === null) return;
  const start = config.start as Record<string, any>;
  const command = typeof start.command === "string" ? start.command : "";
  if (!command) return;
  const transport = start.transport === "streamable-http" ? "streamable-http" : "stdio";
  addCandidate(candidates, {
    transport,
    command,
    args: Array.isArray(start.args) ? start.args.filter((arg): arg is string => typeof arg === "string") : [],
    cwd: typeof start.cwd === "string" ? start.cwd : ".",
    ...(typeof start.portEnv === "string" ? { portEnv: start.portEnv } : {}),
    ...(typeof start.path === "string" ? { path: start.path } : {}),
    confidence: "high",
    reason: "connector.json 声明了启动配置",
  });
}

function descriptorEnv(config: Record<string, any> | null, base: PackageAnalysis["env"]): PackageAnalysis["env"] {
  if (!config || !Array.isArray(config.env)) return base;
  const values = new Map(base.map((item) => [item.name, item]));
  for (const value of config.env) {
    if (!value || typeof value !== "object" || typeof value.name !== "string" || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(value.name)) continue;
    values.set(value.name, {
      name: value.name,
      required: Boolean(value.required),
      secret: Boolean(value.secret),
      ...(typeof value.defaultValue === "string" ? { defaultValue: value.defaultValue } : {}),
      ...(typeof value.description === "string" ? { description: value.description } : {}),
      source: "descriptor",
    });
  }
  return [...values.values()];
}

function inferPortEnv(entries: Map<string, Uint8Array>): string | null {
  for (const [path, data] of entries) {
    const source = strFromU8(data);
    const match = /\b([A-Z][A-Z0-9_]*PORT[A-Z0-9_]*)\b/.exec(source) ?? (path === ".env.example" ? /\b([A-Z][A-Z0-9_]+)\s*=/.exec(source) : null);
    if (match?.[1] && /PORT/i.test(match[1])) return match[1];
  }
  return null;
}

export function analyzeConnectorPackage(bytes: Uint8Array): PackageAnalysis {
  const entries = readEntries(bytes);
  const packageJson = json(entries, "package.json");
  const descriptor = connectorDescriptor(entries);
  const pyproject = text(entries, "pyproject.toml");
  const requirements = entries.has("requirements.txt");
  const node = Boolean(packageJson || [...entries.keys()].some((path) => path.endsWith(".js") || path.endsWith(".mjs")));
  const python = Boolean(pyproject || requirements || [...entries.keys()].some((path) => path.endsWith(".py")));
  const inferredRuntime: PackageAnalysis["runtime"] = node ? "node" : python ? "python" : "unknown";
  const runtime: PackageAnalysis["runtime"] = descriptor?.runtime === "node" || descriptor?.runtime === "python" || descriptor?.runtime === "unknown" ? descriptor.runtime : inferredRuntime;
  const candidates: PackageCandidate[] = [];

  inferConnectorDescriptor(descriptor, candidates);
  inferMcpConfig(entries, candidates);
  const scripts = packageJson?.scripts as Record<string, unknown> | undefined;
  if (typeof scripts?.start === "string") addCandidate(candidates, { ...scriptCandidate("npm run start", "package.json 声明了 start 脚本"), confidence: "high" });
  else if (typeof scripts?.dev === "string") addCandidate(candidates, { ...scriptCandidate("npm run dev", "package.json 声明了 dev 脚本"), confidence: "medium" });
  const main = typeof packageJson?.main === "string" ? packageJson.main : null;
  const bin = typeof packageJson?.bin === "string" ? packageJson.bin : packageJson?.bin && typeof packageJson.bin === "object" ? Object.values(packageJson.bin)[0] : null;
  if (typeof bin === "string") addCandidate(candidates, { transport: "stdio", command: "node", args: [bin], cwd: ".", confidence: "high", reason: "package.json 声明了 bin 入口" });
  if (main) addCandidate(candidates, { transport: "stdio", command: "node", args: [main], cwd: ".", confidence: "medium", reason: "package.json 声明了 main 入口" });

  if (pyproject) {
    const script = /run-stdio\s*=\s*["']([^"']+)["']/.exec(pyproject)?.[1];
    if (script) addCandidate(candidates, { transport: "stdio", command: PYTHON_COMMAND, args: ["-m", script.split(":")[0]], cwd: ".", confidence: "high", reason: "pyproject.toml 声明了 stdio 入口" });
  }
  const pythonFiles = [...entries.keys()].filter((path) => path.endsWith(".py"));
  const pythonEntry = ["server.py", "main.py", "index.py"].find((path) => entries.has(path))
    ?? pythonFiles.find((path) => /(?:mcp.*server|server.*mcp)/i.test(path.split("/").at(-1) ?? ""))
    ?? pythonFiles[0];
  if (pythonEntry) addCandidate(candidates, { transport: "stdio", command: PYTHON_COMMAND, args: [pythonEntry], cwd: ".", confidence: "medium", reason: "发现 Python 入口文件" });
  if (entries.has("run-stdio.sh")) addCandidate(candidates, { transport: "stdio", command: "sh", args: ["run-stdio.sh"], cwd: ".", confidence: "high", reason: "发现 run-stdio.sh 启动脚本" });
  if (entries.has("run-stdio.py")) addCandidate(candidates, { transport: "stdio", command: PYTHON_COMMAND, args: ["run-stdio.py"], cwd: ".", confidence: "high", reason: "发现 run-stdio.py 启动脚本" });

  const portEnv = inferPortEnv(entries);
  const hasHttpPath = [...entries.values()].some((data) => /\/mcp\b/.test(strFromU8(data)));
  const processCandidate = candidates.find((candidate) => candidate.transport === "stdio");
  if (portEnv && processCandidate) {
    addCandidate(candidates, {
      transport: "streamable-http",
      command: processCandidate.command,
      args: processCandidate.args,
      cwd: processCandidate.cwd,
      portEnv,
      path: hasHttpPath ? "/mcp" : "/mcp",
      confidence: "medium",
      reason: `发现 ${portEnv} 端口变量，按本地 HTTP MCP 服务生成候选`,
    });
  }
  if (candidates.length === 0) {
    candidates.push({ transport: "stdio", command: "", args: [], cwd: ".", confidence: "low", reason: "未识别到明确入口，需要用户确认启动命令" });
  }

  const install = descriptor?.install && typeof descriptor.install === "object" && typeof descriptor.install.command === "string"
    ? { command: descriptor.install.command, args: Array.isArray(descriptor.install.args) ? descriptor.install.args.filter((arg: unknown): arg is string => typeof arg === "string") : [] }
    : requirements
    ? { command: PYTHON_COMMAND, args: ["-m", "pip", "install", "-r", "requirements.txt"] }
    : packageJson && entries.has("package-lock.json")
      ? { command: "npm", args: ["install"] }
      : null;
  const build = typeof scripts?.build === "string" ? scriptCandidate("npm run build", "package.json 声明了 build 脚本") : null;
  const parsedEnv = parseEnv(entries);
  const knownEnv = new Set(parsedEnv.map((item) => item.name));
  const env = [...parsedEnv, ...inferTransportEnv(entries).filter((item) => !knownEnv.has(item.name))];
  return { runtime, candidates, env: descriptorEnv(descriptor, env), install, build: build ? { command: build.command, args: build.args } : null };
}
