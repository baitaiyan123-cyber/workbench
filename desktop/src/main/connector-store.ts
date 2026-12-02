import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { dirname } from "node:path";

import type { PackageConnectorInput, ConnectorRecord, RemoteConnectorInput, RemoteConnectorUpdate, ConnectorEnvValue } from "./connector-types";
import type { SecretStore } from "./connector-secrets";

export type LegacyConnectorRecord = { name: string; url: string };

const CONVERSATION_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_NAME_LENGTH = 200;

function normalizeName(name: string): string {
  const trimmed = name.trim();
  if (trimmed.length < 1 || trimmed.length > MAX_NAME_LENGTH) throw new Error("连接器名称无效");
  return trimmed;
}

function normalizeUrl(url: string): string {
  const trimmed = url.trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error("连接器地址无效");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") throw new Error("连接器地址无效");
  return trimmed;
}

const HEADER_NAME_PATTERN = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;

async function storeHeaders(headers: RemoteConnectorInput["headers"], secrets?: SecretStore): Promise<Record<string, ConnectorEnvValue> | undefined> {
  if (!headers) return undefined;
  const result: Record<string, ConnectorEnvValue> = {};
  const seen = new Set<string>();
  for (const item of headers) {
    const name = item.name.trim();
    const value = item.value;
    if (!name || !HEADER_NAME_PATTERN.test(name)) throw new Error("请求头名称无效");
    const key = name.toLowerCase();
    if (seen.has(key)) throw new Error("请求头名称重复");
    seen.add(key);
    if (!value) continue;
    result[name] = item.secret && secrets ? { secretRef: await secrets.put(value) } : value;
  }
  return result;
}

async function removeHeaders(headers: Record<string, ConnectorEnvValue> | undefined, secrets?: SecretStore): Promise<void> {
  if (!headers || !secrets) return;
  for (const value of Object.values(headers)) {
    if (typeof value !== "string") await secrets.remove(value.secretRef);
  }
}

function isLegacyRecord(value: unknown): value is LegacyConnectorRecord {
  if (typeof value !== "object" || value === null) return false;
  const record = value as Record<string, unknown>;
  return typeof record.name === "string" && typeof record.url === "string";
}

function isConnectorRecord(value: unknown): value is ConnectorRecord {
  if (typeof value !== "object" || value === null) return false;
  const record = value as Record<string, unknown>;
  return typeof record.id === "string"
    && typeof record.name === "string"
    && (record.source === "remote" || record.source === "package")
    && (record.transport === "streamable-http" || record.transport === "sse" || record.transport === "stdio")
    && typeof record.desiredEnabled === "boolean";
}

function now(): string {
  return new Date().toISOString();
}

function toLegacy(record: ConnectorRecord): LegacyConnectorRecord | null {
  return record.remote ? { name: record.name, url: record.remote.url } : null;
}

export class ConnectorStore {
  constructor(private readonly filePath: string, private readonly secrets?: SecretStore) {}

  private async write(records: ConnectorRecord[]): Promise<void> {
    await mkdir(dirname(this.filePath), { recursive: true, mode: 0o700 });
    const temporary = `${this.filePath}.${randomUUID()}.tmp`;
    await writeFile(temporary, JSON.stringify(records, null, 2), { mode: 0o600 });
    await rename(temporary, this.filePath);
  }

  private async readRecords(): Promise<ConnectorRecord[]> {
    let parsed: unknown;
    try {
      parsed = JSON.parse(await readFile(this.filePath, "utf8")) as unknown;
    } catch {
      return [];
    }
    if (!Array.isArray(parsed)) return [];
    if (parsed.every(isConnectorRecord)) return parsed;
    if (!parsed.every(isLegacyRecord)) return [];
    const migrated = parsed.map((item) => {
      const timestamp = now();
      return {
        id: randomUUID(),
        name: item.name,
        source: "remote" as const,
        transport: "streamable-http" as const,
        desiredEnabled: true,
        createdAt: timestamp,
        updatedAt: timestamp,
        remote: { url: item.url },
      } satisfies ConnectorRecord;
    });
    await this.write(migrated);
    return migrated;
  }

  async listRecords(): Promise<ConnectorRecord[]> {
    return this.readRecords();
  }

  async getRecord(id: string): Promise<ConnectorRecord | null> {
    return (await this.readRecords()).find((item) => item.id === id) ?? null;
  }

  async addRemote(input: RemoteConnectorInput): Promise<ConnectorRecord[]> {
    const name = normalizeName(input.name);
    const url = normalizeUrl(input.url);
    const records = await this.readRecords();
    if (records.some((item) => item.name === name)) throw new Error("连接器名称已存在");
    const tokenRef = input.token && this.secrets ? await this.secrets.put(input.token) : undefined;
    const headers = await storeHeaders(input.headers, this.secrets);
    const timestamp = now();
    const record: ConnectorRecord = {
      id: randomUUID(),
      name,
      source: "remote",
      transport: input.transport ?? "streamable-http",
      desiredEnabled: true,
      createdAt: timestamp,
      updatedAt: timestamp,
      remote: { url, ...(input.path ? { path: input.path } : {}), ...(tokenRef ? { tokenRef } : {}), ...(headers ? { headers } : {}) },
    };
    const next = [...records, record];
    await this.write(next);
    return next;
  }

  async importPackage(input: PackageConnectorInput): Promise<ConnectorRecord[]> {
    const name = normalizeName(input.name);
    const records = await this.readRecords();
    if (records.some((item) => item.name === name)) throw new Error("连接器名称已存在");
    const timestamp = now();
    const record: ConnectorRecord = {
      id: randomUUID(),
      name,
      source: "package",
      transport: input.transport,
      desiredEnabled: false,
      createdAt: timestamp,
      updatedAt: timestamp,
      package: {
        packagePath: input.packagePath,
        runtime: input.runtime,
        command: input.command,
        args: [...input.args],
        cwd: input.cwd,
        env: { ...input.env },
        ...(input.envSchema ? { envSchema: input.envSchema.map((item) => ({ ...item })) } : {}),
        installState: "not-installed",
        ...(input.install ? { install: { command: input.install.command, args: [...input.install.args] } } : {}),
        ...(input.portEnv ? { portEnv: input.portEnv } : {}),
        ...(input.path ? { path: input.path } : {}),
      },
    };
    const next = [...records, record];
    await this.write(next);
    return next;
  }

  async updateRecord(id: string, input: RemoteConnectorUpdate): Promise<ConnectorRecord[]> {
    const name = normalizeName(input.name);
    const url = normalizeUrl(input.url);
    const records = await this.readRecords();
    const index = records.findIndex((item) => item.id === id);
    if (index === -1) throw new Error("连接器不存在");
    if (records.some((item, position) => position !== index && item.name === name)) throw new Error("连接器名称已存在");
    const current = records[index];
    if (!current.remote) throw new Error("本地连接器不能使用远程地址编辑");
    let tokenRef = current.remote.tokenRef;
    if (input.token !== undefined) {
      if (tokenRef && this.secrets) await this.secrets.remove(tokenRef);
      tokenRef = input.token && this.secrets ? await this.secrets.put(input.token) : undefined;
    }
    let headers = current.remote.headers;
    if (input.headers !== undefined) {
      await removeHeaders(headers, this.secrets);
      headers = await storeHeaders(input.headers, this.secrets);
    }
    const nextRemote = { ...current.remote, url };
    if (input.path !== undefined) {
      if (input.path) nextRemote.path = input.path;
      else delete nextRemote.path;
    }
    if (input.token !== undefined) {
      if (tokenRef) nextRemote.tokenRef = tokenRef;
      else delete nextRemote.tokenRef;
    }
    if (input.headers !== undefined) {
      if (headers && Object.keys(headers).length) nextRemote.headers = headers;
      else delete nextRemote.headers;
    }
    const nextRecord: ConnectorRecord = {
      ...current,
      name,
      transport: input.transport ?? current.transport,
      updatedAt: now(),
      remote: nextRemote,
    };
    const next = records.map((item, position) => (position === index ? nextRecord : item));
    await this.write(next);
    return next;
  }

  async setDesiredEnabled(id: string, enabled: boolean): Promise<ConnectorRecord[]> {
    const records = await this.readRecords();
    const index = records.findIndex((item) => item.id === id);
    if (index === -1) throw new Error("连接器不存在");
    const next = records.map((item, position) => (position === index ? { ...item, desiredEnabled: enabled, updatedAt: now() } : item));
    await this.write(next);
    return next;
  }

  async setPackageInstallState(id: string, installState: NonNullable<ConnectorRecord["package"]>["installState"]): Promise<ConnectorRecord[]> {
    const records = await this.readRecords();
    const index = records.findIndex((item) => item.id === id);
    const packageInfo = index === -1 ? null : records[index].package;
    if (index === -1 || !packageInfo) throw new Error("连接器不存在");
    const current = records[index];
    const nextRecord: ConnectorRecord = { ...current, updatedAt: now(), package: { ...packageInfo, installState } };
    const next = records.map((item, position) => (position === index ? nextRecord : item));
    await this.write(next);
    return next;
  }

  async removeRecord(id: string): Promise<ConnectorRecord[]> {
    const records = await this.readRecords();
    const target = records.find((item) => item.id === id);
    if (!target) throw new Error("连接器不存在");
    if (target.remote?.tokenRef && this.secrets) await this.secrets.remove(target.remote.tokenRef);
    await removeHeaders(target.remote?.headers, this.secrets);
    const next = records.filter((item) => item.id !== id);
    await this.write(next);
    return next;
  }

  // Legacy name-based API remains until renderer and IPC migrate to stable IDs.
  async list(): Promise<LegacyConnectorRecord[]> {
    return (await this.readRecords()).map(toLegacy).filter((item): item is LegacyConnectorRecord => item !== null);
  }

  async get(name: string): Promise<LegacyConnectorRecord | null> {
    const record = (await this.readRecords()).find((item) => item.name === name);
    return record ? toLegacy(record) : null;
  }

  async add(name: string, url: string): Promise<LegacyConnectorRecord[]> {
    await this.addRemote({ name, url });
    return this.list();
  }

  async update(name: string, newName: string, url: string): Promise<LegacyConnectorRecord[]> {
    const target = (await this.readRecords()).find((item) => item.name === name);
    if (!target) throw new Error("连接器不存在");
    await this.updateRecord(target.id, { name: newName, url });
    return this.list();
  }

  async remove(name: string): Promise<LegacyConnectorRecord[]> {
    const target = (await this.readRecords()).find((item) => item.name === name);
    if (!target) throw new Error("连接器不存在");
    await this.removeRecord(target.id);
    return this.list();
  }
}

export class ConnectorSelectionStore {
  constructor(private readonly filePath: string) {}

  private async read(): Promise<Record<string, string[]>> {
    try {
      const parsed = JSON.parse(await readFile(this.filePath, "utf8")) as unknown;
      if (typeof parsed !== "object" || parsed === null) return {};
      const records: Record<string, string[]> = {};
      for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
        if (!CONVERSATION_ID_PATTERN.test(key)) continue;
        const raw = typeof value === "string" ? [value] : Array.isArray(value) ? value : [];
        const ids = Array.from(new Set(raw.filter((item): item is string => typeof item === "string" && item.length > 0)));
        if (ids.length) records[key] = ids;
      }
      return records;
    } catch {
      return {};
    }
  }

  private async write(records: Record<string, string[]>): Promise<void> {
    await mkdir(dirname(this.filePath), { recursive: true, mode: 0o700 });
    await writeFile(this.filePath, JSON.stringify(records, null, 2), { mode: 0o600 });
  }

  async get(conversationId: string): Promise<string[]> {
    if (!CONVERSATION_ID_PATTERN.test(conversationId)) return [];
    return (await this.read())[conversationId] ?? [];
  }

  async set(conversationId: string, ids: string[]): Promise<void> {
    if (!CONVERSATION_ID_PATTERN.test(conversationId)) throw new Error("会话 ID 无效");
    const unique = Array.from(new Set(ids.filter((item) => item.length > 0)));
    const records = await this.read();
    if (unique.length === 0) delete records[conversationId];
    else records[conversationId] = unique;
    await this.write(records);
  }

  async removeConnector(id: string): Promise<void> {
    const records = await this.read();
    let changed = false;
    for (const [key, ids] of Object.entries(records)) {
      if (!ids.includes(id)) continue;
      const next = ids.filter((item) => item !== id);
      if (next.length) records[key] = next;
      else delete records[key];
      changed = true;
    }
    if (changed) await this.write(records);
  }

  async renameConnector(oldId: string, newId: string): Promise<void> {
    const records = await this.read();
    let changed = false;
    for (const [key, ids] of Object.entries(records)) {
      if (!ids.includes(oldId)) continue;
      records[key] = Array.from(new Set(ids.map((item) => (item === oldId ? newId : item))));
      changed = true;
    }
    if (changed) await this.write(records);
  }
}

export async function resolveConnectors(store: ConnectorStore, names: string[]): Promise<LegacyConnectorRecord[]> {
  const records: LegacyConnectorRecord[] = [];
  for (const name of names) {
    try {
      const record = await store.get(name);
      if (record) records.push(record);
    } catch {
      // 缺失或读取异常的名字静默跳过,保证发送时解析安全
    }
  }
  return records;
}

export async function resolveConnectorRecords(store: ConnectorStore, ids: string[]): Promise<ConnectorRecord[]> {
  const records: ConnectorRecord[] = [];
  for (const id of ids) {
    try {
      const record = await store.getRecord(id);
      if (record) records.push(record);
    } catch {
      // 缺失或读取异常的 ID 静默跳过,保证发送时解析安全
    }
  }
  return records;
}
