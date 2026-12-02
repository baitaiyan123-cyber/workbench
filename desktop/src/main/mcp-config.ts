import { createHash } from "node:crypto";
import type { ConnectorRuntimeTarget } from "./connector-types";

export type McpTransport = "streamable-http" | "sse" | "stdio";

export type McpPackageMetadata = {
  source: "package";
  packagePath: string;
  runtime: "node" | "python" | "unknown";
  transport?: "stdio" | "streamable-http";
  installState: "not-installed" | "installing" | "ready" | "failed";
  install?: { command: string; args: string[] };
  envSchema?: Array<{ name: string; required: boolean; secret: boolean; defaultValue?: string; description?: string; source?: string }>;
  portEnv?: string;
};

export const MCP_PACKAGE_METADATA_KEY = "x-agent-workbench";

export type McpServerConfig = {
  type?: McpTransport;
  url?: string;
  headers?: Record<string, string>;
  path?: string;
  command?: string;
  args?: string[];
  cwd?: string;
  env?: Record<string, string>;
  [MCP_PACKAGE_METADATA_KEY]?: McpPackageMetadata;
  [key: string]: unknown;
};

export type McpConfigDocument = {
  mcpServers: Record<string, McpServerConfig>;
  [key: string]: unknown;
};

export type McpDiagnostic = {
  path: string;
  message: string;
  severity: "error" | "warning";
  line?: number;
  column?: number;
};

export type McpConfigParseResult = {
  document: McpConfigDocument;
  diagnostics: McpDiagnostic[];
  secretRefs: string[];
};

export function getMcpPackageMetadata(config: McpServerConfig): McpPackageMetadata | null {
  const metadata = config[MCP_PACKAGE_METADATA_KEY];
  if (!isRecord(metadata) || metadata.source !== "package" || typeof metadata.packagePath !== "string") return null;
  return metadata as unknown as McpPackageMetadata;
}

const KNOWN_SERVER_KEYS = new Set(["type", "url", "headers", "path", "command", "args", "cwd", "env", MCP_PACKAGE_METADATA_KEY]);
const HTTP_TOKEN = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const SECRET_REFERENCE = /\$\{secret:([^}]*)\}/g;
const ASCII_CONTROL = /[\u0000-\u001f\u007f]/;
const URL_SCHEME = /^[A-Za-z][A-Za-z0-9+.-]*:/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasOwn(value: object, key: PropertyKey): boolean {
  return Object.prototype.hasOwnProperty.call(value, key);
}

function addDiagnostic(
  diagnostics: McpDiagnostic[],
  path: string,
  message: string,
  severity: McpDiagnostic["severity"] = "error",
): void {
  diagnostics.push({ path, message, severity });
}

function isAbsolutePath(value: string): boolean {
  return value.startsWith("/")
    || value.startsWith("\\")
    || /^[A-Za-z]:[\\/]/.test(value);
}

function hasParentPathSegment(value: string): boolean {
  return value.split(/[\\/]/).some((segment) => segment === "..");
}

function isSafeUrlPath(value: string): boolean {
  return value.startsWith("/")
    && !value.includes("//")
    && !value.includes("\\")
    && !URL_SCHEME.test(value)
    && !ASCII_CONTROL.test(value)
    && !/[?#]/.test(value);
}

function createEmptyDocument(): McpConfigDocument {
  const document = Object.create(null) as McpConfigDocument;
  document.mcpServers = Object.create(null) as Record<string, McpServerConfig>;
  return document;
}

function scanSecretRefs(value: unknown, secretRefs: string[], seen: Set<string>): void {
  if (typeof value === "string") {
    SECRET_REFERENCE.lastIndex = 0;
    for (const match of value.matchAll(SECRET_REFERENCE)) {
      const name = match[1].trim();
      if (name && !seen.has(name)) {
        seen.add(name);
        secretRefs.push(name);
      }
    }
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) scanSecretRefs(item, secretRefs, seen);
    return;
  }
  if (isRecord(value)) {
    for (const item of Object.values(value)) scanSecretRefs(item, secretRefs, seen);
  }
}

export function findTokenOutsideJsonString(source: string, token: string): number {
  let inString = false;
  let escaped = false;
  for (let index = 0; index < source.length; index += 1) {
    const character = source[index];
    if (inString) {
      if (escaped) escaped = false;
      else if (character === "\\") escaped = true;
      else if (character === '"') inString = false;
      continue;
    }
    if (source.startsWith(token, index)) return index;
    if (character === '"') inString = true;
  }
  return -1;
}

function jsonErrorOffset(source: string, message: string): number {
  const position = message.match(/\b(?:at\s+)?position\s+(\d+)\b/i);
  if (position) {
    const parsedOffset = Number(position[1]);
    if (Number.isFinite(parsedOffset)) return Math.min(Math.max(parsedOffset, 0), source.length);
  }

  const quotedToken = message.match(/Unexpected token\s+['"](.+?)['"]/i);
  const token = quotedToken?.[1] ?? message.match(/Unexpected token\s+([^\s,]+)/i)?.[1];
  if (token) {
    const tokenOffset = findTokenOutsideJsonString(source, token);
    if (tokenOffset >= 0) return tokenOffset;
  }
  return source.length;
}

function lineColumnAt(source: string, offset: number): { line: number; column: number } {
  let line = 1;
  let column = 1;
  let index = 0;
  while (index < offset) {
    const character = source[index];
    if (character === "\r") {
      if (source[index + 1] === "\n" && index + 1 < offset) index += 1;
      line += 1;
      column = 1;
    } else if (character === "\n") {
      line += 1;
      column = 1;
    } else {
      column += 1;
    }
    index += 1;
  }
  return { line, column };
}

function parseJsonError(source: string, error: unknown): McpDiagnostic {
  const message = error instanceof Error ? error.message : "Invalid JSON";
  const location = lineColumnAt(source, jsonErrorOffset(source, message));
  return {
    path: "",
    message,
    severity: "error",
    ...location,
  };
}

function validateHeaders(
  headers: unknown,
  path: string,
  diagnostics: McpDiagnostic[],
): void {
  if (!isRecord(headers)) {
    addDiagnostic(diagnostics, path, "headers must be an object");
    return;
  }
  for (const [name, value] of Object.entries(headers)) {
    const headerPath = `${path}.${name}`;
    if (!HTTP_TOKEN.test(name) || ASCII_CONTROL.test(name)) {
      addDiagnostic(diagnostics, headerPath, "header name must be an HTTP token without control characters");
    }
    if (typeof value !== "string") {
      addDiagnostic(diagnostics, headerPath, "header value must be a string");
    } else if (ASCII_CONTROL.test(value)) {
      addDiagnostic(diagnostics, headerPath, "header value must not contain control characters");
    }
  }
}

function validateArgs(args: unknown, path: string, diagnostics: McpDiagnostic[]): void {
  if (!Array.isArray(args)) {
    addDiagnostic(diagnostics, path, "args must be an array of strings");
    return;
  }
  args.forEach((value, index) => {
    if (typeof value !== "string") addDiagnostic(diagnostics, `${path}.${index}`, "argument must be a string");
  });
}

function validateEnv(env: unknown, path: string, diagnostics: McpDiagnostic[]): void {
  if (!isRecord(env)) {
    addDiagnostic(diagnostics, path, "env must be an object");
    return;
  }
  for (const [name, value] of Object.entries(env)) {
    const envPath = `${path}.${name}`;
    if (!ENV_NAME.test(name)) addDiagnostic(diagnostics, envPath, "environment variable name is invalid");
    if (typeof value !== "string") addDiagnostic(diagnostics, envPath, "environment variable value must be a string");
  }
}

function validateServer(name: string, config: McpServerConfig, diagnostics: McpDiagnostic[]): void {
  const basePath = `mcpServers.${name}`;
  const packageMetadata = getMcpPackageMetadata(config);
  const isPackage = packageMetadata?.source === "package";
  if (name.length === 0) addDiagnostic(diagnostics, basePath, "server name must not be empty");
  for (const key of Object.keys(config)) {
    if (!KNOWN_SERVER_KEYS.has(key)) addDiagnostic(diagnostics, `${basePath}.${key}`, "unknown server field", "warning");
  }

  const hasUrl = hasOwn(config, "url");
  const hasCommand = hasOwn(config, "command");
  const hasType = hasOwn(config, "type");
  if (!hasUrl && !hasCommand) {
    addDiagnostic(diagnostics, basePath, "server must define either url or command");
  } else if (hasUrl && hasCommand) {
    addDiagnostic(diagnostics, basePath, "server cannot define both url and command");
  }

  if (hasUrl) {
    if (typeof config.url !== "string") {
      addDiagnostic(diagnostics, `${basePath}.url`, "url must be a string");
    } else if (ASCII_CONTROL.test(config.url)) {
      addDiagnostic(diagnostics, `${basePath}.url`, "url must not contain ASCII control characters");
    } else {
      try {
        const parsed = new URL(config.url);
        if ((parsed.protocol !== "http:" && parsed.protocol !== "https:") || !parsed.hostname) {
          addDiagnostic(diagnostics, `${basePath}.url`, "url must use http or https");
        }
      } catch {
        addDiagnostic(diagnostics, `${basePath}.url`, "url must be a valid URL");
      }
    }
  }

  if (hasType && config.type !== undefined && config.type !== "streamable-http" && config.type !== "sse" && config.type !== "stdio") {
    addDiagnostic(diagnostics, `${basePath}.type`, "type must be streamable-http, sse, or stdio");
  }
  const hasHeaders = hasOwn(config, "headers");
  if (hasHeaders) {
    if (hasCommand && !hasUrl) {
      addDiagnostic(diagnostics, `${basePath}.headers`, "headers are not allowed for command servers");
    } else {
      validateHeaders(config.headers, `${basePath}.headers`, diagnostics);
    }
  }
  const hasPath = hasOwn(config, "path");
  if (hasPath) {
    if (hasCommand && !hasUrl) {
      addDiagnostic(diagnostics, `${basePath}.path`, "path is not allowed for command servers");
    } else if (typeof config.path !== "string") {
      addDiagnostic(diagnostics, `${basePath}.path`, "path must be a string");
    } else if (!isSafeUrlPath(config.path)) {
      addDiagnostic(diagnostics, `${basePath}.path`, "path must be a single-slash URL path without query, fragment, scheme, or control characters");
    }
  }

  if (hasUrl) {
    if (config.type === "stdio") addDiagnostic(diagnostics, `${basePath}.type`, "stdio type requires a command server");
    for (const key of ["command", "args", "cwd", "env"]) {
      if (hasOwn(config, key)) {
        addDiagnostic(diagnostics, `${basePath}.${key}`, `${key} is not allowed for URL servers`);
      }
    }
  } else if (hasCommand) {
    if (hasType && config.type !== undefined && config.type !== "stdio" && !isPackage) {
      addDiagnostic(diagnostics, `${basePath}.type`, "command servers may only use type stdio");
    }
    if (typeof config.command !== "string" || config.command.trim() === "") {
      addDiagnostic(diagnostics, `${basePath}.command`, "command must be a non-empty string");
    }
    if (hasOwn(config, "args")) validateArgs(config.args, `${basePath}.args`, diagnostics);
    if (hasOwn(config, "cwd")) {
      if (typeof config.cwd !== "string" || isAbsolutePath(config.cwd) || hasParentPathSegment(config.cwd)) {
        addDiagnostic(diagnostics, `${basePath}.cwd`, "cwd must be a relative path without .. segments");
      }
    }
    if (hasOwn(config, "env")) validateEnv(config.env, `${basePath}.env`, diagnostics);
  }
}

function normalizeDocument(value: Record<string, unknown>, diagnostics: McpDiagnostic[]): McpConfigDocument {
  const document = createEmptyDocument();
  for (const key of Object.keys(value)) {
    if (key !== "mcpServers") document[key] = value[key];
    if (key !== "mcpServers") addDiagnostic(diagnostics, key, "unknown top-level field", "warning");
  }

  if (!isRecord(value.mcpServers)) {
    addDiagnostic(diagnostics, "mcpServers", "mcpServers must be an object");
    return document;
  }

  for (const [name, rawConfig] of Object.entries(value.mcpServers)) {
    const path = `mcpServers.${name}`;
    if (!isRecord(rawConfig)) {
      addDiagnostic(diagnostics, path, "server configuration must be an object");
      continue;
    }
    const config = Object.create(null) as McpServerConfig;
    for (const [key, item] of Object.entries(rawConfig)) config[key] = item;
    if ((!hasOwn(config, "type") || config.type === undefined) && hasOwn(config, "url")) config.type = "streamable-http";
    document.mcpServers[name] = config;
    validateServer(name, config, diagnostics);
  }
  return document;
}

export function parseMcpConfig(source: string): McpConfigParseResult {
  const diagnostics: McpDiagnostic[] = [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(source);
  } catch (error) {
    diagnostics.push(parseJsonError(source, error));
    return { document: createEmptyDocument(), diagnostics, secretRefs: [] };
  }

  const secretRefs: string[] = [];
  scanSecretRefs(parsed, secretRefs, new Set());
  if (!isRecord(parsed)) {
    addDiagnostic(diagnostics, "", "configuration root must be an object");
    return { document: createEmptyDocument(), diagnostics, secretRefs };
  }

  return {
    document: normalizeDocument(parsed, diagnostics),
    diagnostics,
    secretRefs,
  };
}

export function mcpServerId(name: string): string {
  return `mcp-${createHash("sha256").update(name).digest("hex").slice(0, 32)}`;
}

export function normalizeMcpServer(name: string, config: McpServerConfig): ConnectorRuntimeTarget {
  const diagnostics: McpDiagnostic[] = [];
  validateServer(name, config, diagnostics);
  const errors = diagnostics.filter((diagnostic) => diagnostic.severity === "error");
  if (errors.length > 0) {
    throw new Error(errors.map((diagnostic) => `${diagnostic.path}: ${diagnostic.message}`).join("; "));
  }

  const hasUrl = hasOwn(config, "url");
  const hasType = hasOwn(config, "type");
  const hasCommand = hasOwn(config, "command");
  const packageMetadata = getMcpPackageMetadata(config);
  const target: ConnectorRuntimeTarget = {
    id: mcpServerId(name),
    name,
    source: packageMetadata?.source === "package" ? "package" : "remote",
    transport: hasCommand
      ? (packageMetadata?.transport === "streamable-http" ? "streamable-http" : "stdio")
      : (hasType && config.type !== undefined ? config.type : "streamable-http"),
  };

  if (hasUrl) target.url = config.url;
  if (hasOwn(config, "headers")) target.headers = { ...config.headers };
  if (hasOwn(config, "path")) target.path = config.path;
  if (hasCommand) target.command = config.command;
  if (hasOwn(config, "args") && config.args !== undefined) target.args = [...config.args];
  if (hasOwn(config, "cwd")) target.cwd = config.cwd;
  if (hasOwn(config, "env")) target.env = { ...config.env };
  return target;
}
