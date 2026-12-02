import { mkdir, readFile, rename, stat, unlink, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { dirname } from "node:path";

import type { SecretStore } from "./connector-secrets";
import type { ConnectorRecord } from "./connector-types";
import { MCP_PACKAGE_METADATA_KEY, type McpConfigDocument, type McpConfigParseResult, type McpPackageMetadata, type McpServerConfig } from "./mcp-config";

type FileSystemError = NodeJS.ErrnoException;

function isMissing(error: unknown): boolean {
  return (error as FileSystemError | null)?.code === "ENOENT";
}

function emptyDocument(): McpConfigDocument {
  const document = Object.create(null) as McpConfigDocument;
  document.mcpServers = Object.create(null) as Record<string, McpServerConfig>;
  return document;
}

function formatDocument(document: McpConfigDocument): string {
  const source = JSON.stringify(document, null, 2);
  if (source === undefined) throw new Error("MCP config must be JSON serializable");
  return `${source}\n`;
}

const SECRET_REFERENCE = /\$\{secret:([^}]*)\}/g;

async function resolveSecretString(value: string, secrets: SecretStore, cache: Map<string, string>): Promise<string> {
  SECRET_REFERENCE.lastIndex = 0;
  let result = "";
  let offset = 0;
  for (const match of value.matchAll(SECRET_REFERENCE)) {
    const name = match[1].trim();
    if (!name) throw new Error("secret ref must not be empty");
    result += value.slice(offset, match.index);
    let resolved = cache.get(name);
    if (resolved === undefined && !cache.has(name)) {
      const secret = await secrets.get(name);
      if (secret === null) throw new Error(`secret ref not found: ${name}`);
      resolved = secret;
      cache.set(name, resolved);
    }
    result += resolved;
    offset = match.index + match[0].length;
  }
  return `${result}${value.slice(offset)}`;
}

async function resolveSecretValue(value: unknown, secrets: SecretStore, cache: Map<string, string>): Promise<unknown> {
  if (typeof value === "string") return resolveSecretString(value, secrets, cache);
  if (Array.isArray(value)) return Promise.all(value.map((item) => resolveSecretValue(item, secrets, cache)));
  if (typeof value !== "object" || value === null) return value;
  const resolved = Object.create(null) as Record<string, unknown>;
  for (const [key, item] of Object.entries(value)) {
    resolved[key] = await resolveSecretValue(item, secrets, cache);
  }
  return resolved;
}

export async function resolveMcpServerSecrets(config: McpServerConfig, secrets: SecretStore): Promise<McpServerConfig> {
  return await resolveSecretValue(config, secrets, new Map()) as McpServerConfig;
}

function safeAppendPath(url: string, path: string | undefined): string {
  if (!path) return url;
  const normalizedPath = path.startsWith("/") ? path : `/${path}`;
  if (
    normalizedPath.includes("\\")
    || normalizedPath.includes("//")
    || normalizedPath.includes("?")
    || normalizedPath.includes("#")
    || normalizedPath.split("/").some((segment) => segment === "..")
    || /[\u0000-\u001f\u007f]/.test(normalizedPath)
    || url.includes(normalizedPath)
  ) return url;

  const suffixIndex = [url.indexOf("?"), url.indexOf("#")]
    .filter((index) => index >= 0)
    .sort((left, right) => left - right)[0] ?? url.length;
  const base = url.slice(0, suffixIndex);
  const suffix = url.slice(suffixIndex);
  return `${base.endsWith("/") ? base.slice(0, -1) : base}${normalizedPath}${suffix}`;
}

function migrateHeaderValue(value: unknown): string | undefined {
  if (typeof value === "string") return value;
  if (typeof value !== "object" || value === null) return undefined;
  const secretRef = Object.prototype.hasOwnProperty.call(value, "secretRef")
    ? (value as { secretRef?: unknown }).secretRef
    : undefined;
  return typeof secretRef === "string" && secretRef.length > 0 ? `\${secret:${secretRef}}` : undefined;
}

export function migrateRemoteRecords(records: ConnectorRecord[]): McpConfigDocument {
  const mcpServers = Object.create(null) as Record<string, McpServerConfig>;
  for (const record of records) {
    if (record.source !== "remote" || !record.remote) continue;

    const config = Object.create(null) as McpServerConfig;
    config.type = record.transport === "sse" ? "sse" : "streamable-http";
    config.url = safeAppendPath(record.remote.url, record.remote.path);

    const headers = Object.create(null) as Record<string, string>;
    for (const [name, value] of Object.entries(record.remote.headers ?? {})) {
      const migrated = migrateHeaderValue(value);
      if (migrated !== undefined) headers[name] = migrated;
    }
    if (record.remote.tokenRef) headers.Authorization = `Bearer \${secret:${record.remote.tokenRef}}`;
    if (Object.keys(headers).length > 0) config.headers = headers;
    mcpServers[record.name] = config;
  }

  const document = Object.create(null) as McpConfigDocument;
  document.mcpServers = mcpServers;
  return document;
}

function packageRecordConfig(record: ConnectorRecord): McpServerConfig | null {
  const packageInfo = record.package;
  if (!packageInfo) return null;
  const env: Record<string, string> = {};
  for (const [name, value] of Object.entries(packageInfo.env)) {
    env[name] = typeof value === "string" ? value : `\${secret:${value.secretRef}}`;
  }
  const metadata: McpPackageMetadata = {
    source: "package",
    packagePath: packageInfo.packagePath,
    runtime: packageInfo.runtime,
    transport: record.transport === "streamable-http" ? "streamable-http" : "stdio",
    installState: packageInfo.installState,
    ...(packageInfo.install ? { install: { command: packageInfo.install.command, args: [...packageInfo.install.args] } } : {}),
    ...(packageInfo.envSchema ? { envSchema: packageInfo.envSchema.map((item) => ({ ...item })) } : {}),
    ...(packageInfo.portEnv ? { portEnv: packageInfo.portEnv } : {}),
  };
  const config = Object.create(null) as McpServerConfig;
  config.command = packageInfo.command;
  config.args = [...packageInfo.args];
  config.cwd = packageInfo.cwd;
  if (Object.keys(env).length > 0) config.env = env;
  if (packageInfo.path) config.path = packageInfo.path;
  config[MCP_PACKAGE_METADATA_KEY] = metadata;
  return config;
}

export function migrateConnectorRecords(records: ConnectorRecord[]): McpConfigDocument {
  const document = migrateRemoteRecords(records);
  for (const record of records) {
    if (record.source !== "package") continue;
    const config = packageRecordConfig(record);
    if (config) document.mcpServers[record.name] = config;
  }
  return document;
}

export class McpConfigStore {
  constructor(private readonly filePath: string) {}

  async read(): Promise<{ source: string; mtimeMs: number | null }> {
    try {
      const [source, metadata] = await Promise.all([
        readFile(this.filePath, "utf8"),
        stat(this.filePath),
      ]);
      return { source, mtimeMs: metadata.mtimeMs };
    } catch (error) {
      if (!isMissing(error)) throw error;
      return { source: formatDocument(emptyDocument()), mtimeMs: null };
    }
  }

  async save(document: McpConfigDocument): Promise<void> {
    const directory = dirname(this.filePath);
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const temporaryPath = `${this.filePath}.${randomUUID()}.tmp`;
    const backupPath = `${this.filePath}.bak`;
    let temporaryCreated = false;
    try {
      await writeFile(temporaryPath, formatDocument(document), { mode: 0o600 });
      temporaryCreated = true;

      let previous: Buffer | null = null;
      try {
        previous = await readFile(this.filePath);
      } catch (error) {
        if (!isMissing(error)) throw error;
      }
      if (previous !== null) await writeFile(backupPath, previous, { mode: 0o600 });
      await rename(temporaryPath, this.filePath);
      temporaryCreated = false;
    } finally {
      if (temporaryCreated) await unlink(temporaryPath).catch(() => undefined);
    }
  }

  async saveParsed(parsed: McpConfigParseResult): Promise<void> {
    if (parsed.diagnostics.some((diagnostic) => diagnostic.severity === "error")) {
      throw new Error("MCP config contains validation errors");
    }
    await this.save(parsed.document);
  }

  async importSource(source: string): Promise<void> {
    let parsed: unknown;
    try {
      parsed = JSON.parse(source);
    } catch (error) {
      const message = error instanceof Error ? error.message : "Invalid JSON";
      throw new Error(`Invalid MCP JSON: ${message}`);
    }
    await this.save(parsed as McpConfigDocument);
  }

  exportSource(document: McpConfigDocument, redact: boolean): string {
    void redact;
    return formatDocument(document);
  }

  async hasChanged(previousMtimeMs: number | null): Promise<boolean> {
    let currentMtimeMs: number | null = null;
    try {
      currentMtimeMs = (await stat(this.filePath)).mtimeMs;
    } catch (error) {
      if (!isMissing(error)) throw error;
    }
    return currentMtimeMs !== previousMtimeMs;
  }
}

export class McpStateStore {
  constructor(private readonly filePath: string) {}

  private async readState(): Promise<Record<string, boolean>> {
    try {
      const parsed = JSON.parse(await readFile(this.filePath, "utf8")) as unknown;
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return Object.create(null) as Record<string, boolean>;
      const state = Object.create(null) as Record<string, boolean>;
      for (const [name, enabled] of Object.entries(parsed as Record<string, unknown>)) {
        if (typeof enabled === "boolean") state[name] = enabled;
      }
      return state;
    } catch {
      return Object.create(null) as Record<string, boolean>;
    }
  }

  private async writeState(state: Record<string, boolean>): Promise<void> {
    await mkdir(dirname(this.filePath), { recursive: true, mode: 0o700 });
    await writeFile(this.filePath, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
  }

  async list(): Promise<Record<string, boolean>> {
    return this.readState();
  }

  async set(name: string, enabled: boolean): Promise<void> {
    const state = await this.readState();
    state[name] = enabled;
    await this.writeState(state);
  }

  async delete(name: string): Promise<void> {
    const state = await this.readState();
    delete state[name];
    await this.writeState(state);
  }

  async initialize(defaults: Record<string, boolean>): Promise<void> {
    try {
      await stat(this.filePath);
      return;
    } catch (error) {
      if (!isMissing(error)) throw error;
    }
    await this.writeState(defaults);
  }
}
